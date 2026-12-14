from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Dict
from typing import Iterator
from typing import List
from typing import Tuple
from unittest.mock import MagicMock

import pytest
from typer.testing import CliRunner

import kleinkram.core
from kleinkram.api import file_transfer
from kleinkram.api.file_transfer import DownloadResult
from kleinkram.api.file_transfer import attachments_folder
from kleinkram.api.file_transfer import download_mcap_attachments
from kleinkram.api.mcap_attachments import AttachmentCorrupted
from kleinkram.api.mcap_attachments import local_attachment_path
from kleinkram.api.mcap_attachments import read_attachment_index
from kleinkram.api.mcap_attachments import save_attachment
from kleinkram.api.query import FileQuery
from kleinkram.api.range_reader import HttpRangeReader
from kleinkram.models import FileState
from tests.mcap_helpers import plain
from tests.mcap_helpers import remote_file
from tests.mcap_helpers import serve

mcap_writer = pytest.importorskip("mcap.writer")

START_NS = 1_789_718_908_000_000_000
ATTACHMENTS: Dict[str, bytes] = {
    "calibration/cam0.yaml": b"camera_matrix: [1.0, 0.0, 0.0]\n" * 64,
    "report.json": b'{"verdict": "OK"}',
    # Larger than one piece of the transfer, so it is written in parts.
    "maps/site.bin": bytes(range(256)) * 40_000,
    "../../escape.txt": b"must stay inside the folder",
}


def _write(path: Path, attachments: Dict[str, bytes]) -> None:
    with path.open("wb") as handle:
        writer = mcap_writer.Writer(handle, chunk_size=16 * 1024, compression=mcap_writer.CompressionType.NONE)
        writer.start(profile="ros2", library="test")
        schema = writer.register_schema(name="std_msgs/msg/String", encoding="ros2msg", data=b"string data")
        channel = writer.register_channel(topic="/chatter", message_encoding="cdr", schema_id=schema)
        for index in range(50):
            writer.add_message(channel_id=channel, log_time=START_NS + index, data=b"m" * 512, publish_time=START_NS)
        for offset, (name, data) in enumerate(attachments.items()):
            writer.add_attachment(
                create_time=START_NS + offset,
                log_time=START_NS,
                name=name,
                media_type="application/octet-stream",
                data=data,
            )
        writer.finish()


@pytest.fixture
def recording(tmp_path: Path) -> Iterator[Tuple[str, List[Tuple[int, int]], Path]]:
    path = tmp_path / "remote" / "recording.mcap"
    path.parent.mkdir()
    _write(path, ATTACHMENTS)
    with serve(path) as (url, requests):
        yield url, requests, path


@pytest.fixture
def small_pieces(monkeypatch) -> None:
    monkeypatch.setattr("kleinkram.api.mcap_attachments._PIECE_SIZE", 64 * 1024)


def test_local_path_keeps_folders_and_stays_inside(tmp_path: Path) -> None:
    folder = tmp_path / "x_attachments"
    assert local_attachment_path(folder, "calibration/cam0.yaml") == folder / "calibration" / "cam0.yaml"
    assert local_attachment_path(folder, "../../escape.txt") == folder / "escape.txt"
    assert local_attachment_path(folder, "/etc/passwd") == folder / "etc" / "passwd"
    assert local_attachment_path(folder, "C:\\Windows\\x.dll") == folder / "Windows" / "x.dll"
    assert local_attachment_path(folder, "..") == folder / "attachment"
    assert local_attachment_path(folder, "//home/user/.ssh/keys") == folder / "home" / "user" / ".ssh" / "keys"


def test_index_lists_every_attachment_in_file_order(recording) -> None:
    url, _requests, _path = recording
    with HttpRangeReader(url) as stream:
        records = read_attachment_index(stream)
    assert [r.name for r in records] == list(ATTACHMENTS)
    assert [r.size for r in records] == [len(data) for data in ATTACHMENTS.values()]


def test_saved_attachment_matches_and_transfers_only_its_bytes(recording, tmp_path: Path, small_pieces) -> None:
    url, requests, path = recording
    with HttpRangeReader(url, block_size=4096) as stream:
        record = next(r for r in read_attachment_index(stream) if r.name == "maps/site.bin")
        requests.clear()
        save_attachment(stream, record, tmp_path / "site.bin")

    assert (tmp_path / "site.bin").read_bytes() == ATTACHMENTS["maps/site.bin"]
    transferred = sum(end - start + 1 for start, end in requests)
    assert transferred < record.size + 64 * 1024
    assert transferred < path.stat().st_size


def test_wrong_crc_leaves_no_file(recording, tmp_path: Path, monkeypatch) -> None:
    url, _requests, _path = recording
    with HttpRangeReader(url) as stream:
        record = read_attachment_index(stream)[0]
        monkeypatch.setattr("kleinkram.api.mcap_attachments.zlib.crc32", lambda data, crc=0: 12345)
        with pytest.raises(AttachmentCorrupted):
            save_attachment(stream, record, tmp_path / "out" / "cam0.yaml")
    assert list((tmp_path / "out").iterdir()) == []


def test_index_pointing_elsewhere_fails_loudly(recording, tmp_path: Path) -> None:
    url, _requests, _path = recording
    with HttpRangeReader(url) as stream:
        record = read_attachment_index(stream)[1]
        moved = type(record)(**{**record.__dict__, "offset": record.offset + 1})
        with pytest.raises(AttachmentCorrupted):
            save_attachment(stream, moved, tmp_path / "report.json")


def _download_attachments(url: str, folder: Path, **kwargs) -> DownloadResult:
    result = DownloadResult()
    file = remote_file("recording.mcap")
    original = file_transfer._get_file_download
    original_index = file_transfer._get_indexed_attachments
    file_transfer._get_file_download = lambda client, id, version_id=None: url  # type: ignore[assignment]
    file_transfer._get_indexed_attachments = lambda client, id: None  # type: ignore[assignment]
    try:
        download_mcap_attachments(MagicMock(), file=file, folder=folder, result=result, **kwargs)
    finally:
        file_transfer._get_file_download = original  # type: ignore[assignment]
        file_transfer._get_indexed_attachments = original_index  # type: ignore[assignment]
    return result


def test_download_saves_every_attachment_into_the_folder(recording, tmp_path: Path) -> None:
    url, _requests, _path = recording
    folder = tmp_path / "local" / "recording_attachments"

    result = _download_attachments(url, folder)

    assert result.attachments_saved == len(ATTACHMENTS)
    assert (folder / "calibration" / "cam0.yaml").read_bytes() == ATTACHMENTS["calibration/cam0.yaml"]
    assert (folder / "escape.txt").read_bytes() == ATTACHMENTS["../../escape.txt"]
    assert not (tmp_path / "escape.txt").exists()


def test_download_uses_the_server_index_and_its_version(recording, tmp_path: Path, monkeypatch) -> None:
    url, _requests, _path = recording
    with HttpRangeReader(url) as stream:
        server_index = read_attachment_index(stream)
    versions: List[object] = []

    def download_link(client, id, version_id=None):
        versions.append(version_id)
        return url

    monkeypatch.setattr(file_transfer, "_get_file_download", download_link)
    monkeypatch.setattr(file_transfer, "_get_indexed_attachments", lambda client, id: ("version-2", server_index))
    result = DownloadResult()
    folder = tmp_path / "recording_attachments"

    download_mcap_attachments(MagicMock(), file=remote_file("recording.mcap"), folder=folder, result=result)

    assert versions == ["version-2"]
    assert result.attachments_saved == len(ATTACHMENTS)
    assert (folder / "report.json").read_bytes() == ATTACHMENTS["report.json"]


def test_index_listing_maps_the_api_fields() -> None:
    client = MagicMock()
    client.get.return_value.status_code = 200
    client.get.return_value.json.return_value = {
        "versionUuid": "v1",
        "indexed": True,
        "unindexedCount": None,
        "attachments": [
            {
                "ordinal": 0,
                "name": "a/b.json",
                "mediaType": "application/json",
                "recordOffset": "100",
                "recordLength": "80",
                "dataOffset": "150",
                "size": "26",
                "logTime": "5",
                "createTime": None,
            }
        ],
    }

    version, records = file_transfer._get_indexed_attachments(client, remote_file("x.mcap").id)

    assert version == "v1"
    assert records[0].name == "a/b.json" and records[0].offset == 100 and records[0].size == 26
    assert records[0].create_time == 0


def test_index_listing_is_none_on_a_server_without_it() -> None:
    client = MagicMock()
    client.get.return_value.status_code = 404
    assert file_transfer._get_indexed_attachments(client, remote_file("x.mcap").id) is None
    client.get.return_value.status_code = 200
    client.get.return_value.json.return_value = {"indexed": False, "attachments": [], "versionUuid": "v"}
    assert file_transfer._get_indexed_attachments(client, remote_file("x.mcap").id) is None


def test_second_download_skips_what_is_present(recording, tmp_path: Path) -> None:
    url, _requests, _path = recording
    folder = tmp_path / "recording_attachments"
    _download_attachments(url, folder)

    result = _download_attachments(url, folder)

    assert result.attachments_saved == 0
    assert result.attachments_present == len(ATTACHMENTS)


def test_different_local_file_is_kept_unless_overwrite(recording, tmp_path: Path) -> None:
    url, _requests, _path = recording
    folder = tmp_path / "recording_attachments"
    (folder).mkdir()
    (folder / "report.json").write_bytes(b"my own notes")

    kept = _download_attachments(url, folder)
    assert kept.attachments_not_done == 1
    assert (folder / "report.json").read_bytes() == b"my own notes"

    replaced = _download_attachments(url, folder, overwrite=True)
    assert replaced.attachments_saved == 1
    assert (folder / "report.json").read_bytes() == ATTACHMENTS["report.json"]


def test_attachments_with_the_same_name_get_numbered(tmp_path: Path) -> None:
    path = tmp_path / "remote" / "twice.mcap"
    path.parent.mkdir()
    with path.open("wb") as handle:
        writer = mcap_writer.Writer(handle)
        writer.start(profile="", library="test")
        writer.add_attachment(create_time=0, log_time=0, name="a.txt", media_type="text/plain", data=b"first")
        writer.add_attachment(create_time=0, log_time=1, name="a.txt", media_type="text/plain", data=b"second")
        writer.finish()
    folder = tmp_path / "twice_attachments"
    with serve(path) as (url, _requests):
        _download_attachments(url, folder)

    assert (folder / "a.txt").read_bytes() == b"first"
    assert (folder / "a (2).txt").read_bytes() == b"second"


def test_corrupted_recording_is_skipped_unless_allowed(recording, tmp_path: Path) -> None:
    url, _requests, _path = recording
    result = DownloadResult()
    file = remote_file("recording.mcap", state=FileState.CORRUPTED)
    download_mcap_attachments(MagicMock(), file=file, folder=tmp_path / "f", result=result)
    assert result.attachments_not_done == 1
    assert not (tmp_path / "f").exists()


def test_core_download_attachments_only_skips_the_recording(recording, tmp_path: Path, monkeypatch) -> None:
    url, _requests, path = recording
    notes = remote_file("notes.yaml")
    recording_file = remote_file("recording.mcap", size=path.stat().st_size)
    files = [recording_file, replace(notes, mission_id=recording_file.mission_id)]
    monkeypatch.setattr(kleinkram.api.routes, "get_files", lambda client, file_query: files)
    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, id, version_id=None: url)
    monkeypatch.setattr(file_transfer, "_get_indexed_attachments", lambda client, id: None)
    messages: List[Tuple[str, bool]] = []

    result = kleinkram.core.download(
        client=MagicMock(),
        query=FileQuery(),
        base_dir=tmp_path,
        attachments_only=True,
        on_message_cb=lambda message, is_error: messages.append((message, is_error)),
    )

    assert not (tmp_path / "recording.mcap").exists()
    assert result.attachments_saved == len(ATTACHMENTS)
    assert (tmp_path / "recording_attachments" / "report.json").exists()
    assert any("notes.yaml" in message and not is_error for message, is_error in messages)


def test_core_download_with_attachments_saves_both(recording, tmp_path: Path, monkeypatch) -> None:
    url, _requests, path = recording
    files = [remote_file("recording.mcap", size=path.stat().st_size)]
    monkeypatch.setattr(kleinkram.api.routes, "get_files", lambda client, file_query: files)
    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, id, version_id=None: url)
    monkeypatch.setattr(file_transfer, "_get_indexed_attachments", lambda client, id: None)

    def download_files(client, paths, **kwargs) -> DownloadResult:
        for local in paths:
            local.write_bytes(path.read_bytes())
        return DownloadResult()

    monkeypatch.setattr(file_transfer, "download_files", download_files)

    result = kleinkram.core.download(client=MagicMock(), query=FileQuery(), base_dir=tmp_path, attachments=True)

    assert (tmp_path / "recording.mcap").exists()
    assert result.attachments_saved == len(ATTACHMENTS)
    assert attachments_folder(tmp_path / "recording.mcap") == tmp_path / "recording_attachments"


def test_attachments_only_rejects_a_slice(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        kleinkram.core.download(
            client=MagicMock(),
            query=FileQuery(),
            base_dir=tmp_path,
            attachments_only=True,
            mcap_slice=file_transfer.McapSlice(topics=("/tf",)),
        )


def test_cli_rejects_attachments_only_with_a_slice(monkeypatch, tmp_path: Path) -> None:
    import kleinkram.cli.app as app_module

    monkeypatch.setattr(app_module, "check_config_compatibility", lambda *args, **kwargs: True)
    monkeypatch.setattr(app_module, "check_version_compatibility", lambda: None)
    args = ["download", "-m", "mission", "--dest", str(tmp_path), "--attachments-only", "--topics", "/tf"]

    outcome = CliRunner().invoke(app_module.app, args)

    assert outcome.exit_code == 2
    assert "--attachments-only downloads no messages" in plain(outcome.output)


def test_without_a_stored_crc_overwrite_replaces_a_same_size_file(recording, tmp_path: Path, monkeypatch) -> None:
    url, _requests, _path = recording
    from kleinkram.api import mcap_attachments

    check_head = mcap_attachments._check_head
    monkeypatch.setattr(mcap_attachments, "_check_head", lambda stream, record: (0, check_head(stream, record)[1]))
    folder = tmp_path / "recording_attachments"
    folder.mkdir()
    same_size = b"x" * len(ATTACHMENTS["report.json"])
    (folder / "report.json").write_bytes(same_size)

    kept = _download_attachments(url, folder)
    assert (folder / "report.json").read_bytes() == same_size
    assert kept.attachments_not_done == 0

    _download_attachments(url, folder, overwrite=True)
    assert (folder / "report.json").read_bytes() == ATTACHMENTS["report.json"]


def test_server_index_with_a_cleaned_name_still_reads_the_record(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "remote" / "recording.mcap"
    path.parent.mkdir()
    _write(path, {"notes\0.json": b'{"a": 1}'})
    with serve(path) as (url, _requests):
        with HttpRangeReader(url) as stream:
            server_index = [replace(record, name="notes.json") for record in read_attachment_index(stream)]
        monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, id, version_id=None: url)
        monkeypatch.setattr(file_transfer, "_get_indexed_attachments", lambda client, id: ("v", server_index))
        result = DownloadResult()
        folder = tmp_path / "recording_attachments"

        download_mcap_attachments(MagicMock(), file=remote_file("recording.mcap"), folder=folder, result=result)

    assert result.attachments_saved == 1
    assert (folder / "notes.json").read_bytes() == b'{"a": 1}'


def test_failing_download_link_is_counted_and_does_not_raise(tmp_path: Path, monkeypatch) -> None:
    def no_link(client, id, version_id=None):
        raise RuntimeError("server unavailable")

    monkeypatch.setattr(file_transfer, "_get_file_download", no_link)
    monkeypatch.setattr(file_transfer, "_get_indexed_attachments", lambda client, id: None)
    result = DownloadResult()

    download_mcap_attachments(MagicMock(), file=remote_file("recording.mcap"), folder=tmp_path, result=result)

    assert result.attachments_not_done == 1
