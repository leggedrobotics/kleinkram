from __future__ import annotations

import base64
import datetime
import difflib
import hashlib
import logging
import math
import re
import string
import threading
import traceback
from hashlib import md5
from pathlib import Path
from typing import Any
from typing import Collection
from typing import Dict
from typing import Iterable
from typing import List
from typing import Optional
from typing import Sequence
from typing import Tuple
from typing import TypeVar
from uuid import UUID

import dateutil.parser
import yaml
from rich.console import Console

from kleinkram._version import __version__
from kleinkram.errors import FileNameNotSupported
from kleinkram.errors import FileTypeNotSupported
from kleinkram.errors import TransferCanceledError
from kleinkram.models import File
from kleinkram.naming import FILE_EXTENSIONS
from kleinkram.naming import FILENAME_MAX_LENGTH
from kleinkram.naming import FILENAME_MIN_LENGTH
from kleinkram.naming import UUID_REGEX
from kleinkram.naming import get_file_name_validation_error
from kleinkram.naming import split_file_name
from kleinkram.types import IdLike
from kleinkram.types import PathLike

logger = logging.getLogger(__name__)


# characters allowed in a file name before the extension, see `kleinkram/naming.py`
INTERNAL_ALLOWED_CHARS = string.ascii_letters + string.digits + "_" + "-" + "."
SUPPORT_FILE_TYPES = list(FILE_EXTENSIONS)


def sanitize_path_component(name: str) -> str:
    """Sanitize a path component to prevent path traversal."""
    name = name.replace("/", "_").replace("\\", "_")
    if name in (".", ".."):
        name = name.replace(".", "_")
    return name


def file_paths_from_files(files: Sequence[File], *, dest: Path, allow_nested: bool = False) -> Dict[Path, File]:
    """\
    determines the destinations for a sequence of `File` objects,
    possibly nested by project and mission
    """
    if len(set([file.mission_id for file in files])) > 1 and not allow_nested:
        raise ValueError("files from multiple missions were selected")

    result = {}
    base_dir = dest.resolve()

    for file in files:
        file_name = sanitize_path_component(file.name)
        if not allow_nested:
            path = dest / file_name
        else:
            project_name = sanitize_path_component(file.project_name)
            mission_name = sanitize_path_component(file.mission_name)
            path = dest / project_name / mission_name / file_name

        resolved_path = path.resolve()
        try:
            resolved_path.relative_to(base_dir)
        except ValueError:
            raise ValueError(f"Refusing to download to path outside the destination directory: {resolved_path}")

        result[path] = file

    return result


def upper_camel_case_to_words(s: str) -> List[str]:
    """split `s` given upper camel case to words"""
    return re.sub("([a-z])([A-Z])", r"\1 \2", s).split()


def split_args(args: Sequence[str]) -> Tuple[List[UUID], List[str]]:
    """\
    split a sequece of strings into a list of UUIDs and a list of names
    depending on whether the string is a valid UUID or not
    """
    uuids = []
    names = []
    for arg in args:
        if is_valid_uuid4(arg):
            uuids.append(UUID(arg, version=4))
        else:
            names.append(arg)
    return uuids, names


def check_file_paths(files: Sequence[Path], *, check_filename: bool = True) -> None:
    """\
    checks that files exist, are files and have a supported file suffix

    NOTE: kleinkram treats filesuffixes as filetypes and limits
    the supported suffixes

    set `check_filename` to False to allow filenames that are not sanitized,
    they are then sanitized on upload, see `get_filename`
    """
    for file in files:
        check_file_path(file, check_filename=check_filename)


def file_extension(path: Path) -> str:
    """\
    the lowercased extension of a file name, split like the server does

    not `Path.suffix`: Python 3.14 changed how it splits names with leading
    dots (`...bag` has no suffix there, `.bag` before)
    """
    return split_file_name(path.name)[1].lower()


def check_file_path(file: Path, *, check_filename: bool = True) -> None:
    if file.is_dir():
        raise FileNotFoundError(f"{file} is a directory and not a file")
    if not file.exists():
        raise FileNotFoundError(f"{file} does not exist")
    if file_extension(file) not in SUPPORT_FILE_TYPES:
        raise FileTypeNotSupported(f"only {', '.join(SUPPORT_FILE_TYPES)} files are supported: {file}")
    if check_filename:
        error = get_file_name_validation_error(file.name)
        if error is not None:
            raise FileNameNotSupported(f"{file}: {error}")


def format_traceback(exc: Exception) -> str:
    return "".join(traceback.format_exception(type(exc), value=exc, tb=exc.__traceback__))


def styled_string(*objects: Any, **kwargs: Any) -> str:
    """\
    accepts any object that Console.print can print
    returns the raw string output
    """
    console = Console()
    with console.capture() as capture:
        console.print(*objects, **kwargs, end="")
    return capture.get()


def is_valid_uuid4(uuid: str) -> bool:
    try:
        UUID(uuid, version=4)
        return True
    except ValueError:
        return False


def check_filename_is_sanatized(filename: str) -> bool:
    """\
    whether `filename`, the part of a file name before the extension, is
    valid; see `kleinkram.naming.get_file_name_validation_error` for the reason
    """
    return get_file_name_validation_error(f"{filename}{SUPPORT_FILE_TYPES[0]}") is None


def get_filename(path: Path) -> str:
    """\
    takes a path and returns a valid file name for it, see `kleinkram.naming`

    a valid name is kept as it is, otherwise (`--fix-filenames`):
    - every character that is not allowed becomes "_", also a leading "." or "-"
    - a supported extension is lowercased: `REC.MCAP` -> `REC.mcap`
    - a name longer than 50 characters is cut to 40 + 10 hashed characters
    - a name shorter than 3 characters (or a UUID) gets "_" + 4 hashed characters
      appended: `a.bag` -> `a_<hash>.bag`
    the hashed characters are deterministic given the original file name
    """
    raw_stem, raw_suffix = split_file_name(path.name)
    stem = "".join(char if char in INTERNAL_ALLOWED_CHARS else "_" for char in raw_stem)
    if stem[:1] in (".", "-"):
        stem = f"_{stem[1:]}"
    suffix = raw_suffix.lower() if raw_suffix.lower() in SUPPORT_FILE_TYPES else raw_suffix

    digest = md5(path.name.encode()).hexdigest()
    if len(stem) > FILENAME_MAX_LENGTH:
        stem = f"{stem[:40]}{digest[:10]}"
    elif len(stem) < FILENAME_MIN_LENGTH or UUID_REGEX.fullmatch(stem):
        stem = f"{stem}_{digest[:4]}"

    return f"{stem}{suffix}"


def get_filename_map(file_paths: Sequence[Path]) -> Dict[str, Path]:
    """\
    takes a list of unique filepaths and returns a mapping
    from the original filename to a sanitized internal filename
    see `get_filename` for the internal filename format
    """

    if len(file_paths) != len(set(file_paths)):
        raise ValueError("files paths must be unique")

    paths_by_name: Dict[str, List[Path]] = {}
    for file in file_paths:
        if file.is_dir():
            raise ValueError(f"got dir {file} expected file")

        paths_by_name.setdefault(get_filename(file), []).append(file)

    # files in different directories (e.g. `run1/data.mcap` and `run2/data.mcap`)
    # or names that sanitize to the same value (e.g. `a b.mcap` and `a_b.mcap`)
    # would otherwise silently overwrite each other
    clashes = {name: paths for name, paths in paths_by_name.items() if len(paths) > 1}
    if clashes:
        details = "; ".join(f"{name}: {', '.join(str(p) for p in paths)}" for name, paths in clashes.items())
        raise ValueError(f"multiple files would be uploaded under the same name: {details}")

    return {name: paths[0] for name, paths in paths_by_name.items()}


def get_verify_filename_map(file_paths: Sequence[Path], remote_names: Collection[str]) -> Dict[str, Path]:
    """\
    like `get_filename_map`, but for looking files up in a mission: a file that
    is stored under its local name (e.g. `-dash.bag`, uploaded before the
    current naming rule) is matched by that name, any other file by the name
    an upload would give it (see `get_filename`)
    """
    paths_by_name: Dict[str, List[Path]] = {}
    for file in file_paths:
        name = file.name if file.name in remote_names else get_filename(file)
        paths_by_name.setdefault(name, []).append(file)

    clashes = {name: paths for name, paths in paths_by_name.items() if len(paths) > 1}
    if clashes:
        details = "; ".join(f"{name}: {', '.join(str(p) for p in paths)}" for name, paths in clashes.items())
        raise ValueError(f"multiple files would be verified against the same name: {details}")

    return {name: paths[0] for name, paths in paths_by_name.items()}


HASH_CHUNK_SIZE = 1024 * 1024


def b64_md5(file: Path, cancel_event: Optional[threading.Event] = None) -> str:
    """Base64 MD5 of a file, as the server stores it.

    Hashing a large file takes seconds, so with `cancel_event` it stops
    between chunks and raises `TransferCanceledError` once the event is set.
    """
    hash_md5 = hashlib.md5()
    with open(file, "rb") as f:
        for chunk in iter(lambda: f.read(HASH_CHUNK_SIZE), b""):
            if cancel_event is not None and cancel_event.is_set():
                raise TransferCanceledError("Transfer canceled by user")
            hash_md5.update(chunk)
    binary_digest = hash_md5.digest()
    return base64.b64encode(binary_digest).decode("utf-8")


def _metadata_value_to_string(value: Any) -> str:
    """\
    YAML reads unquoted dates and timestamps (`recorded: 2024-05-13T10:30:00Z`)
    as `date`/`datetime` objects, whose `str()` puts a space between date and
    time; the server expects ISO 8601, so they are sent as `isoformat()`
    """
    if isinstance(value, (datetime.date, datetime.datetime)):
        return value.isoformat()
    return str(value)


def load_metadata(path: Path) -> Dict[str, str]:
    if not path.exists():
        raise FileNotFoundError(f"metadata file not found: {path}")
    try:
        with path.open() as f:
            return {str(k): _metadata_value_to_string(v) for k, v in yaml.safe_load(f).items()}
    except Exception as e:
        raise ValueError(f"could not parse metadata file: {e}")


def parse_metadata_args(args: Iterable[str]) -> Dict[str, str]:
    """\
    `KEY=VALUE` pairs as given to `--meta`; a later value for a key wins
    """
    ret: Dict[str, str] = {}
    for arg in args:
        key, sep, value = arg.partition("=")
        key = key.strip()
        if not sep or not key:
            raise ValueError(f"expected KEY=VALUE, got: {arg!r}")
        ret = merge_metadata(ret, {key: value})
    return ret


def merge_metadata(base: Dict[str, str], overrides: Dict[str, str]) -> Dict[str, str]:
    """\
    `overrides` over `base`, matching keys ignoring case like the server
    matches them to the project's metadata fields
    """
    overridden = {key.lower() for key in overrides}
    merged = {key: value for key, value in base.items() if key.lower() not in overridden}
    merged.update(overrides)
    return merged


_DATE_ONLY = re.compile(r"\d{4}-\d{2}-\d{2}")


def parse_time_bound(value: str, *, end: bool) -> datetime.datetime:
    """\
    a date (`2024-03-14`) or an ISO 8601 time as the bound of a time range

    a date covers the whole UTC day, so as an `end` it is the last instant of
    that day; a time without an offset is read as UTC
    """
    text = value.strip()
    try:
        if _DATE_ONLY.fullmatch(text):
            day = datetime.date.fromisoformat(text)
            return datetime.datetime.combine(
                day, datetime.time.max if end else datetime.time.min, tzinfo=datetime.timezone.utc
            )
        moment = dateutil.parser.isoparse(text)
    except ValueError as e:
        raise ValueError(f"not a date (YYYY-MM-DD) or ISO 8601 time: {value!r}") from e
    if moment.tzinfo is None:
        return moment.replace(tzinfo=datetime.timezone.utc)
    return moment


MINUTES_PER_HOUR = 60


def minutes_to_hours(minutes: float) -> float:
    """\
    the backend stores action template runtime limits in hours,
    whereas the CLI and the SDK express them in minutes
    """
    return minutes / MINUTES_PER_HOUR


def hours_to_minutes(hours: float) -> int:
    """inverse of `minutes_to_hours`, see the note there"""
    return round(hours * MINUTES_PER_HOUR)


def get_supported_api_version() -> Tuple[int, int, int]:
    vers = __version__.split(".")
    return tuple(map(int, vers[:3]))  # type: ignore


T = TypeVar("T")


def singleton_list(x: Optional[T]) -> List[T]:
    return [] if x is None else [x]


def parse_uuid_like(s: IdLike) -> UUID:
    return UUID(str(s))


def parse_path_like(s: PathLike) -> Path:
    return Path(s)


def format_bytes(size_bytes: int | float, speed: bool = False) -> str:
    """Formats a size in bytes into a human-readable string with appropriate units."""
    if size_bytes == 0:
        return "0 B/s" if speed else "0 B"

    units = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"]
    # pick the unit from the magnitude: a negative value keeps its sign instead of
    # failing in math.log, and a value below 1 stays in bytes instead of wrapping
    # around to units[-1]
    magnitude = abs(size_bytes)
    power = math.floor(math.log(magnitude, 1000)) if magnitude >= 1 else 0
    unit_index = min(power, len(units) - 1)

    value = size_bytes / (1000**unit_index)

    unit_suffix = "/s" if speed else ""
    return f"{value:.2f} {units[unit_index]}{unit_suffix}"


def close_matches(name: str, candidates: Iterable[str], limit: int = 3) -> List[str]:
    """\
    the candidates closest to a mistyped `name`, ignoring case like the server

    a candidate also counts as close when it starts with something close to
    `name`, so `robtics` finds `Robotics Manipulation`
    """
    scores = {}
    for candidate in candidates:
        lower, typed = candidate.lower(), name.lower()
        score = difflib.SequenceMatcher(None, typed, lower).ratio()
        if len(typed) >= 3:
            score = max(score, difflib.SequenceMatcher(None, typed, lower[: len(typed)]).ratio())
        if score >= 0.75 and score > scores.get(candidate, 0):
            scores[candidate] = score
    return sorted(scores, key=lambda candidate: (-scores[candidate], candidate))[:limit]
