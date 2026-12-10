"""Read the attachments embedded in a remote MCAP through range requests.

An attachment record is read in place: the summary section indexes where each
one starts, so saving one transfers only its own bytes, never the messages.
"""

from __future__ import annotations

import io
import os
import struct
import threading
import zlib
from dataclasses import dataclass
from pathlib import Path
from pathlib import PurePosixPath
from typing import Callable
from typing import List
from typing import Optional
from typing import Tuple

from kleinkram.api.range_reader import HttpRangeReader
from kleinkram.errors import McapSummaryUnavailable

# Attachment bodies can be large; they go to disk in pieces of this size.
_PIECE_SIZE = 8 * 1024 * 1024
_ATTACHMENT_OPCODE = 0x09
_RECORD_PREFIX = struct.Struct("<BQ")  # opcode, record length
_TIMES = struct.Struct("<QQ")  # log time, create time
_U32 = struct.Struct("<I")
_U64 = struct.Struct("<Q")


class AttachmentCorrupted(RuntimeError):
    """The bytes at an attachment's offset are not the attachment its index names."""


@dataclass(frozen=True)
class AttachmentRecord:
    """Where an attachment sits in the file, as the summary section indexes it."""

    name: str
    media_type: str
    size: int
    log_time: int
    create_time: int
    offset: int
    length: int


def read_attachment_index(stream: HttpRangeReader) -> List[AttachmentRecord]:
    """The attachments a remote MCAP indexes, in file order. Two requests."""
    # Imported lazily so that `klein` starts without paying for the mcap import.
    from mcap.records import AttachmentIndex
    from mcap.records import Footer
    from mcap.stream_reader import StreamReader

    from kleinkram.api.mcap_summary import _check_summary_crc
    from kleinkram.api.mcap_summary import _read_footer

    summary_start, summary_crc = _read_footer(stream)
    if summary_start == 0:
        raise McapSummaryUnavailable("the file has no summary section, so its attachments are not indexed")
    blob = stream.read_exact(summary_start, stream.size - summary_start)
    _check_summary_crc(blob, summary_crc)

    records: List[AttachmentRecord] = []
    for record in StreamReader(io.BytesIO(blob), skip_magic=True).records:
        if isinstance(record, AttachmentIndex):
            records.append(
                AttachmentRecord(
                    name=record.name,
                    media_type=record.media_type,
                    size=record.data_size,
                    log_time=record.log_time,
                    create_time=record.create_time,
                    offset=record.offset,
                    length=record.length,
                )
            )
        elif isinstance(record, Footer):
            break
    return sorted(records, key=lambda r: r.offset)


def local_attachment_path(folder: Path, name: str) -> Path:
    """Where an attachment named `name` is saved inside `folder`.

    Names are often paths (`calibration/cam0.yaml`) and keep their folders. A
    name comes from whoever wrote the recording, so it cannot climb out of
    `folder`: absolute paths, drive letters, `..` and empty parts are dropped.
    """
    parts = [
        part
        for part in PurePosixPath(name.replace("\\", "/")).parts
        if part not in ("", ".", "..") and not part.startswith("/") and not part.endswith(":")
    ]
    if not parts:
        parts = ["attachment"]
    path = folder.joinpath(*parts)
    if not path.resolve().is_relative_to(folder.resolve()):
        raise AttachmentCorrupted(f"attachment name {name!r} points outside {folder}")
    return path


# Name and media type of one attachment; more is not an attachment header.
_MAX_HEAD_SIZE = 1 << 20
_MIN_HEAD_SIZE = _RECORD_PREFIX.size + _TIMES.size + _U32.size + _U32.size + _U64.size


def _body_start(record: AttachmentRecord) -> int:
    """Offset of the attachment's data: the record ends with the data and its CRC.

    Taken from the record's length rather than from its name, which the
    server's index stores cleaned up for display.
    """
    head_size = record.length - record.size - _U32.size
    if not _MIN_HEAD_SIZE <= head_size <= _MAX_HEAD_SIZE:
        raise AttachmentCorrupted(
            f"attachment {record.name!r} at offset {record.offset} has a record length that does not fit its size"
        )
    return record.offset + head_size


def _strip_nul(value: str) -> str:
    return value.replace("\0", "")


def _check_head(stream: HttpRangeReader, record: AttachmentRecord) -> Tuple[int, int]:
    """Verifies the record the index points at.

    Returns the stored CRC (0: none) and the CRC of the fields before the data,
    since the stored CRC covers every field after the record length.
    """
    start = _body_start(record)
    head = stream.read_exact(record.offset, start - record.offset)
    opcode, record_length = _RECORD_PREFIX.unpack_from(head)
    position = _RECORD_PREFIX.size + _TIMES.size
    name_length = _U32.unpack_from(head, position)[0]
    name_start = position + _U32.size
    name_end = name_start + name_length
    media_type_length = _U32.unpack_from(head, name_end)[0] if name_end + _U32.size <= len(head) else -1
    fields_end = name_end + _U32.size + media_type_length + _U64.size
    name = head[name_start:name_end].decode("utf-8", errors="replace")
    data_size = _U64.unpack_from(head, len(head) - _U64.size)[0]
    if (
        opcode != _ATTACHMENT_OPCODE
        or fields_end != len(head)
        or _strip_nul(name) != _strip_nul(record.name)
        or data_size != record.size
        or record_length != record.length - _RECORD_PREFIX.size
    ):
        raise AttachmentCorrupted(
            f"no attachment {record.name!r} at offset {record.offset}, where the file's attachment index points"
        )
    stored_crc = _U32.unpack(stream.read_exact(start + record.size, _U32.size))[0]
    fields_start = _RECORD_PREFIX.size
    return stored_crc, zlib.crc32(head[fields_start:])


def _crc_of_file(path: Path, crc: int) -> int:
    with path.open("rb") as handle:
        for piece in iter(lambda: handle.read(_PIECE_SIZE), b""):
            crc = zlib.crc32(piece, crc)
    return crc


def local_copy_matches(stream: HttpRangeReader, record: AttachmentRecord, path: Path) -> Optional[bool]:
    """Whether `path` already holds this attachment, by size and stored CRC.

    None when a file of the right size is there but the recording stores no
    CRC to compare it with.
    """
    if not path.is_file() or path.stat().st_size != record.size:
        return False
    stored_crc, head_crc = _check_head(stream, record)
    if stored_crc == 0:
        return None
    return _crc_of_file(path, head_crc) == stored_crc


def save_attachment(
    stream: HttpRangeReader,
    record: AttachmentRecord,
    path: Path,
    *,
    cancel_event: Optional[threading.Event] = None,
    on_progress: Optional[Callable[[int], None]] = None,
) -> int:
    """Write one attachment to `path`, checking it against its stored CRC.

    The body goes to a temporary file next to `path`, which only replaces
    `path` once it is complete and its CRC matches. Returns the bytes written.
    """
    stored_crc, crc = _check_head(stream, record)
    start = _body_start(record)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.part")
    try:
        with temporary.open("wb") as handle:
            for position in range(0, record.size, _PIECE_SIZE):
                if cancel_event is not None and cancel_event.is_set():
                    raise KeyboardInterrupt
                piece = stream.read_exact(start + position, min(_PIECE_SIZE, record.size - position))
                crc = zlib.crc32(piece, crc)
                handle.write(piece)
                if on_progress is not None:
                    on_progress(len(piece))
        if stored_crc != 0 and crc != stored_crc:
            raise AttachmentCorrupted(f"attachment {record.name!r} does not match the CRC stored in the file")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return record.size
