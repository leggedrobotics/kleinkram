from __future__ import annotations

import json
import sys
import time
from collections import Counter
from dataclasses import asdict
from datetime import date
from datetime import datetime
from datetime import timedelta
from datetime import timezone
from enum import Enum
from pathlib import Path
from typing import List
from typing import Mapping
from typing import Optional
from typing import Sequence
from typing import Tuple
from typing import Union
from uuid import UUID

import httpx
import typer
from rich.console import Console
from rich.console import Group
from rich.console import RenderableType
from rich.live import Live
from rich.panel import Panel
from rich.rule import Rule
from rich.spinner import Spinner
from rich.table import Column
from rich.table import Table
from rich.text import Text

import kleinkram
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.deser import _parse_date_metadata
from kleinkram.api.mcap_summary import McapInfo
from kleinkram.api.mcap_summary import McapTopic
from kleinkram.config import get_config
from kleinkram.config import get_shared_state
from kleinkram.core import FileVerificationStatus
from kleinkram.models import ActionCompletedConfig
from kleinkram.models import ActionTemplate
from kleinkram.models import ActionTrigger
from kleinkram.models import Diagnostic
from kleinkram.models import Execution
from kleinkram.models import File
from kleinkram.models import FileConfig
from kleinkram.models import FileState
from kleinkram.models import LogEntry
from kleinkram.models import MetadataValue
from kleinkram.models import MetadataValueType
from kleinkram.models import Mission
from kleinkram.models import Project
from kleinkram.models import TimeConfig
from kleinkram.models import TriggerType
from kleinkram.models import UploadAction
from kleinkram.models import UploadPlan
from kleinkram.models import WebhookConfig

FILE_STATE_COLOR = {
    FileState.OK: "green",
    FileState.CORRUPTED: "red",
    FileState.UPLOADING: "yellow",
    FileState.ERROR: "red",
    FileState.CONVERTING: "blue",
    FileState.CONVERSION_ERROR: "red",
    FileState.LOST: "bold red",
    FileState.FOUND: "yellow",
    FileState.CANCELED: "bright_black",
}


FILE_VERIFICATION_STATUS_STYLES = {
    FileVerificationStatus.UPLOADED: "green",
    FileVerificationStatus.UPLOADING: "yellow",
    FileVerificationStatus.MISSING: "yellow",
    FileVerificationStatus.MISMATCHED_HASH: "red",
    FileVerificationStatus.MISMATCHED_SIZE: "red",
    FileVerificationStatus.UNKNOWN: "gray",
    FileVerificationStatus.COMPUTING_HASH: "purple",
}


def _add_placeholder_row(table: Table, skipped: int) -> None:
    first_column = f"... ({skipped} more)"
    table.add_row(first_column, *["..." for _ in range(len(table.columns) - 1)])


# Narrowest a wrapping column gets before columns are hidden; below that, names
# break into fragments too short to read.
WRAPPED_COLUMN_MIN_WIDTH = 10

# Columns each listing hides, in this order, when the terminal is too narrow for
# the full identifiers. The columns never listed here are the ones a reader needs
# to pick a row and copy its identifier.
PROJECTS_HIDE_ORDER = ("description",)
MISSIONS_HIDE_ORDER = ("size", "files", "project", "recorded")
FILES_HIDE_ORDER = ("categories", "size", "project", "recorded", "mission")
EXECUTIONS_HIDE_ORDER = ("created", "project", "template", "mission")
TRIGGERS_HIDE_ORDER = ("type", "template name")
TEMPLATES_HIDE_ORDER = ("Command", "Image Name", "Visibility", "Version")


def _cell_width(cell: object) -> int:
    plain = cell.plain if isinstance(cell, Text) else str(cell)
    return max((Text(line).cell_len for line in plain.splitlines()), default=0)


def _column_widths(column: Column) -> Tuple[int, int]:
    """\
    the width that fits every cell on one line, and the narrowest width the
    column may get; a `no_wrap` column, like an identifier, never gets narrower
    """
    natural = max([_cell_width(column.header), *(_cell_width(cell) for cell in column._cells)])
    if column.no_wrap:
        return natural, natural
    return natural, min(natural, column.min_width or WRAPPED_COLUMN_MIN_WIDTH)


def _table_width(widths: Sequence[int]) -> int:
    # a border and one space of padding on each side of every column, plus the closing border
    return sum(widths) + 3 * len(widths) + 1


def _pin_widths(columns: Sequence[Column], sizes: Mapping[int, Tuple[int, int]], width: int) -> None:
    """\
    starts every column at its narrowest width and hands out the rest of the
    terminal one character at a time to the columns that still wrap
    """
    widths = {id(column): sizes[id(column)][1] for column in columns}
    slack = width - _table_width(list(widths.values()))
    growing = [column for column in columns if widths[id(column)] < sizes[id(column)][0]]
    while slack > 0 and growing:
        for column in list(growing):
            if slack == 0:
                break
            widths[id(column)] += 1
            slack -= 1
            if widths[id(column)] == sizes[id(column)][0]:
                growing.remove(column)
    for column in columns:
        column.width = widths[id(column)]


def _table_as_records(table: Table, width: int) -> Group:
    """\
    one block of `header  value` lines per row, for terminals too narrow for
    even the columns a listing never hides; each value goes below its header
    when a header and an identifier do not fit on one line
    """
    header_width = max(_cell_width(column.header) for column in table.columns)
    identifier_width = max(
        (_column_widths(column)[0] for column in table.columns if column.no_wrap),
        default=0,
    )
    stacked = header_width + 2 + identifier_width > width

    parts: List[RenderableType] = []
    for index in range(table.row_count):
        record = Table.grid(padding=(0, 2))
        record.add_column(overflow="fold")
        if not stacked:
            record.columns[0].style = "bold"
            record.columns[0].no_wrap = True
            record.add_column(overflow="fold")
        for column in table.columns:
            cell = column._cells[index]
            if _cell_width(cell) == 0:
                continue
            if not isinstance(cell, Text):
                cell = Text(str(cell), style=column.style or "")
            if stacked:
                record.add_row(Text(str(column.header), style="bold"))
                record.add_row(cell)
            else:
                record.add_row(column.header, cell)
        parts.append(Rule(f"{table.title} {index + 1}/{table.row_count}", align="left", style="dim"))
        parts.append(record)
    return Group(*parts)


def fit_table(table: Table, width: int, *, hide_order: Sequence[str]) -> Tuple[RenderableType, List[str]]:
    """\
    fits a listing into `width` columns without cutting identifiers: hides the
    columns in `hide_order` one by one until the rest fit at their narrowest,
    and prints one record per row when even that is too wide

    returns what to print and the headers of the hidden columns
    """
    if table.row_count == 0:
        return table, []

    sizes = {id(column): _column_widths(column) for column in table.columns}
    if _table_width([sizes[id(column)][0] for column in table.columns]) <= width:
        return table, []

    columns = list(table.columns)
    hidden: List[str] = []
    for header in [None, *hide_order]:
        if header is not None:
            remaining = [column for column in columns if column.header != header]
            if len(remaining) == len(columns):
                continue
            columns = remaining
            hidden.append(header)
        if _table_width([sizes[id(column)][1] for column in columns]) <= width:
            table.columns = columns
            table.expand = False
            _pin_widths(columns, sizes, width)
            return table, hidden

    return _table_as_records(table, width), []


def print_listing_table(table: Table, *, hide_order: Sequence[str]) -> None:
    console = Console()
    renderable, hidden = fit_table(table, console.width, hide_order=hide_order)
    console.print(renderable)
    if hidden:
        Console(stderr=True).print(
            f"{', '.join(hidden)} hidden, terminal too narrow",
            style="dim",
            highlight=False,
        )


def file_state_to_text(file_state: FileState) -> Text:
    return Text(file_state.value, style=FILE_STATE_COLOR[file_state])


def file_verification_status_to_text(
    file_verification_status: FileVerificationStatus,
) -> Text:
    return Text(
        file_verification_status.value,
        style=FILE_VERIFICATION_STATUS_STYLES[file_verification_status],
    )


def kleinkram_json_default(obj):
    if isinstance(obj, UUID):
        return str(obj)
    if isinstance(obj, Enum):
        return obj.value
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    if isinstance(obj, set):
        return list(obj)
    raise TypeError(f"Object of type {type(obj)} is not JSON serializable")


def format_bytes(size: int) -> str:
    """
    Converts a size in bytes to a human-readable string (e.g., KB, MB, GB, TB).

    Args:
        size (int): The size in bytes.

    Returns:
        str: A formatted string representing the size in appropriate units.
    """

    if size < 0:
        raise ValueError("Size must be a non-negative integer")

    # Define units and their thresholds
    units = ["B", "KB", "MB", "GB", "TB", "PB", "EB"]
    index = 0

    fsize: float = size
    while round(fsize, 2) >= 1000 and index < len(units) - 1:
        fsize /= 1000.0
        index += 1

    # Format to 2 decimal places if needed
    if index == 0:  # Bytes don't need decimals
        return f"{int(fsize)} {units[index]}"
    else:
        return f"{fsize:.2f} {units[index]}"


MetadataValueInternalType = Union[str, float, bool, date]


def parse_metadata_value(value: MetadataValue) -> MetadataValueInternalType:
    if value.value == "" and value.type_ in (MetadataValueType.NUMBER, MetadataValueType.DATE):
        return value.value
    if value.type_ in [
        MetadataValueType.STRING,
        MetadataValueType.LINK,
        MetadataValueType.LOCATION,
    ]:
        return value.value
    if value.type_ == MetadataValueType.NUMBER:
        return float(value.value)
    if value.type_ == MetadataValueType.BOOLEAN:
        return value.value == "true"
    if value.type_ == MetadataValueType.DATE:
        return date.fromisoformat(_parse_date_metadata(value.value))
    assert False, "unreachable"


# for a time that is unknown, e.g. the recording time of a file without one
UNKNOWN_TIME = "–"


def _as_utc(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        return moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def format_timestamp(moment: Optional[datetime]) -> str:
    """\
    RFC 3339 in UTC to the second, e.g. `2024-03-14T08:12:04Z`

    UTC reads the same on every machine, including a remote shell whose time
    zone the reader does not know
    """
    if moment is None:
        return UNKNOWN_TIME
    return _as_utc(moment).strftime("%Y-%m-%dT%H:%M:%SZ")


def format_recorded(start: Optional[datetime], end: Optional[datetime]) -> str:
    """\
    the recording time for a table cell, in UTC

    `2024-03-14 08:12Z` for a recording within one day, the days alone for a
    longer one (`2023-07-02..07-04`)
    """
    if start is None:
        return UNKNOWN_TIME
    start = _as_utc(start)
    last_day = _as_utc(end).date() if end is not None else start.date()
    if last_day == start.date():
        return start.strftime("%Y-%m-%d %H:%MZ")
    if last_day.year != start.year:
        return f"{start:%Y-%m-%d}..{last_day:%Y-%m-%d}"
    return f"{start:%Y-%m-%d}..{last_day:%m-%d}"


def format_duration(seconds: Optional[float]) -> str:
    """\
    `1h 33m 4s`; below a minute with the fraction, e.g. `12.5s`
    """
    if seconds is None:
        return UNKNOWN_TIME
    if seconds < 60:
        return f"{seconds:.3g}s"
    minutes, secs = divmod(round(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    days, hours = divmod(hours, 24)
    parts = [(days, "d"), (hours, "h"), (minutes, "m"), (secs, "s")]
    while parts[0][0] == 0:
        parts.pop(0)
    return " ".join(f"{value}{unit}" for value, unit in parts)


def projects_to_table(projects: Sequence[Project]) -> Table:
    table = Table(title="projects", expand=True)
    table.add_column("id", style="green", no_wrap=True)
    table.add_column("name")
    table.add_column("description", overflow="fold")

    for project in projects:
        table.add_row(str(project.id), project.name, project.description)
    return table


def missions_to_table(missions: Sequence[Mission], *, server_order: bool = False) -> Table:
    """\
    `server_order` keeps the order of `missions`, sorted by the server;
    otherwise they are grouped by project
    """
    table = Table(title="missions", expand=True)
    table.add_column("project")
    table.add_column("name")
    table.add_column("id", style="green", no_wrap=True)
    table.add_column("recorded", no_wrap=True)
    table.add_column("files")
    table.add_column("size")

    # order by project, name
    missions_sorted = sorted(missions, key=lambda m: (m.project_name, m.name)) if not server_order else list(missions)

    if not missions_sorted:
        return table
    last_project: Optional[str] = None
    for mission in missions_sorted:
        # add delimiter row if project changes
        if last_project is not None and last_project != mission.project_name and not server_order:
            table.add_section()
        last_project = mission.project_name

        table.add_row(
            mission.project_name,
            mission.name,
            str(mission.id),
            format_recorded(mission.recording_start, mission.recording_end),
            str(mission.number_of_files),
            format_bytes(mission.size),
        )
    return table


def files_to_table(
    files: Sequence[File], *, title: str = "files", delimiters: bool = True, server_order: bool = False
) -> Table:
    """\
    `server_order` keeps the order of `files`, sorted by the server;
    otherwise they are grouped by project and mission
    """
    table = Table(title=title, expand=True)
    table.add_column("project", overflow="fold")
    table.add_column("mission", overflow="fold")
    table.add_column("name", overflow="fold")
    table.add_column("id", style="green", no_wrap=True)
    table.add_column("state")
    table.add_column("recorded", no_wrap=True)
    table.add_column("size")
    table.add_column("categories")

    if server_order:
        files_sorted = list(files)
        delimiters = False
    else:
        files_sorted = sorted(files, key=lambda f: (f.project_name, f.mission_name, f.name))

    if not files_sorted:
        return table

    last_mission: Optional[str] = None
    for file in files_sorted:
        if last_mission is not None and last_mission != file.mission_name and delimiters:
            table.add_section()
        last_mission = file.mission_name

        table.add_row(
            file.project_name,
            file.mission_name,
            file.name,
            Text(str(file.id), style="green"),
            file_state_to_text(file.state),
            format_recorded(file.recording_start, file.recording_end),
            format_bytes(file.size),
            ", ".join(file.categories),
        )

    return table


def file_info_table(file: File) -> Table:
    table = Table("k", "v", title=f"file info: {file.name}", show_header=False)

    table.add_row("name", file.name)
    table.add_row("id", Text(str(file.id), style="green"))
    table.add_row("project", file.project_name)
    table.add_row("project id", Text(str(file.project_id), style="green"))
    table.add_row("mission", file.mission_name)
    table.add_row("mission id", Text(str(file.mission_id), style="green"))
    table.add_row("recorded start", format_timestamp(file.recording_start))
    table.add_row("recorded end", format_timestamp(file.recording_end))
    table.add_row("duration", format_duration(file.duration_seconds))
    table.add_row("uploaded", format_timestamp(file.uploaded_at))
    table.add_row("created", format_timestamp(file.created_at))
    table.add_row("updated", format_timestamp(file.updated_at))
    table.add_row("size", format_bytes(file.size))
    table.add_row("state", file_state_to_text(file.state))
    if file.state_comment:
        table.add_row("state comment", Text(file.state_comment, style="dim"))
    table.add_row("categories", ", ".join(file.categories))
    table.add_row("topics", ", ".join(file.topics))
    table.add_row("hash", file.hash)
    table.add_row("type", file.type_)

    return table


def format_log_time(nanoseconds: int) -> str:
    """An MCAP log time as ISO 8601, which `klein download --start-time` takes back."""
    seconds, fraction = divmod(nanoseconds, 1_000_000_000)
    moment = datetime.fromtimestamp(seconds, tz=timezone.utc)
    return f"{moment:%Y-%m-%dT%H:%M:%S}.{fraction:09d}Z"


def _mcap_chunks_text(info: McapInfo) -> str:
    if info.chunk_count == 0:
        return "none indexed"

    names = ", ".join("uncompressed" if name == "none" else name for name in sorted(info.compression))
    text = f"{info.chunk_count}, {names}"
    if not info.message_indexed:
        text += ", no message index"
    if info.compressed_size != info.uncompressed_size and info.compressed_size > 0:
        ratio = info.uncompressed_size / info.compressed_size
        return f"{text} ({format_bytes(info.compressed_size)}, {ratio:.1f}x)"
    return f"{text} ({format_bytes(info.uncompressed_size)})"


def mcap_info_table(info: McapInfo, *, name: str) -> Table:
    table = Table("k", "v", title=f"mcap summary: {name}", show_header=False)

    table.add_row("profile", info.profile)
    table.add_row("written by", info.library)
    table.add_row("messages", f"{info.message_count:,}" if info.message_count is not None else "unknown")
    if info.start_time is not None and info.end_time is not None and info.duration is not None:
        table.add_row("start", format_log_time(info.start_time))
        table.add_row("end", format_log_time(info.end_time))
        table.add_row("duration", f"{timedelta(seconds=round(info.duration))} ({info.duration:.2f} s)")
    table.add_row("chunks", _mcap_chunks_text(info))
    table.add_row("attachments", str(len(info.attachments)))
    table.add_row("metadata records", str(len(info.latest_metadata)))
    return table


COVERAGE_CELLS = 20


def _format_frequency(topic: McapTopic) -> str:
    if topic.frequency is not None:
        return f"{topic.frequency:.1f}" if topic.frequency >= 10 else f"{topic.frequency:.2f}"
    # Known to have no rate: a one-shot topic, or a single message.
    if topic.message_count is not None and topic.chunk_count:
        return "—"
    return ""


def _format_offset(seconds: float) -> str:
    minutes, secs = divmod(round(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def coverage_strip(coverage: List[Tuple[int, int]], start: int, end: int, cells: int = COVERAGE_CELLS) -> str:
    """`cells` characters across [start, end]: full where the topic has data."""
    width = (end - start) / cells
    strip = []
    for cell in range(cells):
        cell_start = start + cell * width
        cell_end = start + (cell + 1) * width
        # Cells are half open, except the last, which holds the final message.
        last = cell == cells - 1
        hit = any(hi >= cell_start and (lo < cell_end or last) for lo, hi in coverage)
        strip.append("█" if hit else "░")
    return "".join(strip)


def mcap_topics_table(info: McapInfo) -> Table:
    # Unknown when any chunk lacks a message index; then no topic has coverage.
    span: Optional[Tuple[int, int]] = None
    if info.start_time is not None and info.end_time is not None and info.end_time > info.start_time:
        if any(topic.coverage is not None for topic in info.topics):
            span = (info.start_time, info.end_time)

    table = Table(title="topics", expand=True)
    table.add_column("topic", overflow="fold")
    table.add_column("type", overflow="fold")
    table.add_column("encoding")
    table.add_column("messages", justify="right")
    table.add_column("mean Hz", justify="right")
    if span is not None:
        table.add_column(f"coverage  0:00 ─── {_format_offset((span[1] - span[0]) / 1e9)}", no_wrap=True)

    max_table_size = get_shared_state().max_table_size
    for topic in info.topics[:max_table_size]:
        row = [
            topic.name,
            topic.message_type,
            topic.message_encoding,
            f"{topic.message_count:,}" if topic.message_count is not None else "",
            _format_frequency(topic),
        ]
        if span is not None:
            row.append(coverage_strip(topic.coverage, *span) if topic.coverage is not None else "")
        table.add_row(*row)

    if len(info.topics) > max_table_size:
        _add_placeholder_row(table, skipped=len(info.topics) - max_table_size)
    return table


def mcap_attachments_table(info: McapInfo) -> Table:
    table = Table(title="attachments", expand=True)
    table.add_column("name", overflow="fold")
    table.add_column("media type")
    table.add_column("size", justify="right")
    table.add_column("log time")

    for attachment in info.attachments:
        table.add_row(
            attachment.name,
            attachment.media_type,
            format_bytes(attachment.size),
            format_log_time(attachment.log_time),
        )
    return table


def mcap_metadata_table(info: McapInfo) -> Table:
    table = Table(title="metadata records", expand=True)
    table.add_column("name", overflow="fold")
    table.add_column("values", overflow="fold")

    written = Counter(record.name for record in info.metadata)
    for name, record in info.latest_metadata.items():
        label = Text(name)
        if written[name] > 1:
            # Appended rather than updated: only the last one is current.
            label.append(f"\nlast of {written[name]} records", style="dim")

        if record.values is None:
            values = Text("pass --metadata to read", style="dim")
        else:
            values = Text("\n".join(f"{key}: {value}" for key, value in record.values.items()))
        table.add_row(label, values)
    return table


def print_mcap_info(info: McapInfo, *, file: File, schemas: bool, pprint: bool) -> None:
    """\
    prints the summary of an mcap to stdout
    either using pprint or as json for piping
    """
    if not pprint:
        payload = {
            "id": file.id,
            "name": file.name,
            **asdict(info),
            "duration": info.duration,
            "per_message_access": info._per_message_access,
        }
        print(json.dumps(payload, default=kleinkram_json_default))
        return

    console = Console()
    console.print(mcap_info_table(info, name=file.name))
    console.print(mcap_topics_table(info))
    if info.attachments:
        console.print(mcap_attachments_table(info))
    if info.metadata:
        console.print(mcap_metadata_table(info))
    if schemas:
        for schema in info.schemas:
            body = Text(schema.definition) if schema.definition is not None else Text("binary schema", style="dim")
            console.print(Panel(body, title=f"{schema.name} ({schema.encoding})", title_align="left"))


def mission_info_table(mission: Mission, print_metadata: bool = True) -> Tuple[Table, ...]:
    table = Table("k", "v", title=f"mission info: {mission.name}", show_header=False)

    # TODO: add more fields as we store more information in the Mission object
    table.add_row("name", mission.name)
    table.add_row("id", Text(str(mission.id), style="green"))
    table.add_row("project", mission.project_name)
    table.add_row("project id", Text(str(mission.project_id), style="green"))
    table.add_row("recorded start", format_timestamp(mission.recording_start))
    table.add_row("recorded end", format_timestamp(mission.recording_end))
    table.add_row("created", format_timestamp(mission.created_at))
    table.add_row("updated", format_timestamp(mission.updated_at))
    table.add_row("size", format_bytes(mission.size))
    table.add_row("files", str(mission.number_of_files))
    table.add_row(
        "README file",
        Text(str(mission.readme_file_id), style="green") if mission.readme_file_id else "README.md",
    )

    if not print_metadata:
        return (table,)

    metadata_table = Table("k", "v", title="mission metadata", show_header=False)
    kv_pairs_sorted = sorted([(k, v) for k, v in mission.metadata.items()], key=lambda x: x[0])
    for k, v in kv_pairs_sorted:
        metadata_table.add_row(k, str(parse_metadata_value(v)))

    return table, metadata_table


def project_info_table(project: Project) -> Table:
    table = Table("k", "v", title=f"project info: {project.name}", show_header=False)

    # TODO: add more fields as we store more information in the Project object
    table.add_row("id", Text(str(project.id), style="green"))
    table.add_row("name", project.name)
    table.add_row("description", project.description)
    table.add_row("created", format_timestamp(project.created_at))
    table.add_row("updated", format_timestamp(project.updated_at))
    table.add_row("required metadata types", ", ".join(project.required_metadata_types))

    return table


def file_verification_status_table(
    file_status: Mapping[Path, FileVerificationStatus],
) -> Table:
    table = Table(title="file status")
    table.add_column("filename", style="cyan")
    table.add_column("status", style="green")
    for path, status in file_status.items():
        table.add_row(str(path), file_verification_status_to_text(status))
    return table


def print_file_verification_status(file_status: Mapping[Path, FileVerificationStatus], *, pprint: bool) -> None:
    """\
    prints the file verification status to stdout / stderr
    either using pprint or as a list for piping
    """
    if pprint:
        table = file_verification_status_table(file_status)
        Console().print(table)
    else:
        # verified paths on stdout for piping, every problem with its reason on stderr
        for path, status in file_status.items():
            if status == FileVerificationStatus.UPLOADED:
                print(path, file=sys.stdout, flush=True)
            else:
                print(f"{status.value}: {path}", file=sys.stderr, flush=True)


UPLOAD_ACTION_STYLES = {
    UploadAction.UPLOAD: "green",
    UploadAction.NEW_VERSION: "green",
    UploadAction.SKIP_SAME: "dim",
    UploadAction.SKIP_DIFFERENT: "bold red",
    UploadAction.SKIP_UNCHECKED: "yellow",
}


def upload_action_token(action: UploadAction) -> str:
    """stable, machine readable name of an action, e.g. `skip-different`"""
    return action.name.lower().replace("_", "-")


def upload_plan_table(plan: UploadPlan) -> Table:
    table = Table("local path", "name in mission", "size", "action", title="dry run")
    # like the other tables, show at most --max-lines rows; the summary below
    # the table and the script output (--no-verbose) always cover every file
    max_table_size = get_shared_state().max_table_size
    for entry in plan.files[:max_table_size]:
        action = entry.action.value
        if entry.action == UploadAction.SKIP_UNCHECKED and entry.remote_state is not None:
            action = f"{action}, remote state {entry.remote_state.value}"
        table.add_row(
            Text(str(entry.path)),  # Text, not str: rich would read `[raw]` in a path as markup
            Text(entry.name),
            format_bytes(entry.size),
            Text(action, style=UPLOAD_ACTION_STYLES[entry.action]),
        )
    if len(plan.files) > max_table_size:
        _add_placeholder_row(table, skipped=len(plan.files) - max_table_size)
    return table


TSV_ESCAPES = str.maketrans({"\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r"})


def tsv_field(value: object) -> str:
    """\
    one field of a tab separated line: backslash, tab, newline and carriage
    return are escaped as `\\\\`, `\\t`, `\\n` and `\\r`, so every value stays
    one field on one line (directory names may contain them)
    """
    return str(value).translate(TSV_ESCAPES)


def print_upload_plan(plan: UploadPlan, *, pprint: bool) -> None:
    """\
    prints what `klein upload` would do

    with `pprint` a table for humans, otherwise one tab separated line
    `<action>\t<local path>\t<name in mission>` per file on stdout for
    scripts (fields escaped with `tsv_field`); the summary goes to stderr then
    """
    mission = f"{plan.project_name}/{plan.mission_name}"
    to_upload = [e for e in plan.files if e.action in (UploadAction.UPLOAD, UploadAction.NEW_VERSION)]
    different = [e for e in plan.files if e.action == UploadAction.SKIP_DIFFERENT]
    unchecked = [e for e in plan.files if e.action == UploadAction.SKIP_UNCHECKED]
    n_skipped = len(plan.files) - len(to_upload)

    lines = ["Dry run: nothing was uploaded or created."]
    lines.append(f"Mission {mission} would be created." if plan.creates_mission else f"Mission {mission} exists.")
    summary = f"Would upload {len(to_upload)} file(s) ({format_bytes(sum(e.size for e in to_upload))}), skip {n_skipped}."

    warnings = []
    if different:
        warnings.append(
            f"{len(different)} file(s) would be skipped although a different file with the same name is in the "
            "mission. Rename them, or upload them with --new-version."
        )
    if unchecked:
        warnings.append(
            f"{len(unchecked)} file(s) would be skipped because a file with the same name is in the mission, "
            "but its content could not be compared (it is not in state OK yet)."
        )

    if pprint:
        console = Console()
        for line in lines:
            console.print(line)
        console.print(upload_plan_table(plan))
        console.print(summary)
        for warning in warnings:
            console.print(warning, style="bold red")
        return

    for entry in plan.files:
        fields = (upload_action_token(entry.action), entry.path, entry.name)
        print("\t".join(tsv_field(field) for field in fields), flush=True)
    for line in [*lines, summary, *warnings]:
        print(line, file=sys.stderr, flush=True)


def print_listing_footer(*, shown: int, total: int, noun: str, sort: Optional[Enum] = None) -> None:
    """\
    tells on stderr that a list was cut to its first entries: the newest,
    or the first by `sort`
    """
    if shown >= total:
        return
    order = "newest first" if sort is None else f"first by {sort.value}"
    Console(stderr=True).print(
        f"{shown} of {total:,} {noun}, {order}. Show more with -n/--limit (-n 0 for all).",
        style="dim",
        highlight=False,
    )


def print_files(files: Sequence[File], *, pprint: bool, server_order: bool = False) -> None:
    """\
    prints the files to stdout / stderr
    either using pprint or as a list for piping
    """
    if pprint:
        print_listing_table(files_to_table(files, server_order=server_order), hide_order=FILES_HIDE_ORDER)
    else:
        for file in files:
            stream = sys.stdout if file.state == FileState.OK else sys.stderr
            print(file.id, file=stream, flush=True)


def print_missions(missions: Sequence[Mission], *, pprint: bool, server_order: bool = False) -> None:
    """\
    prints the missions to stdout
    either using pprint or as a list for piping
    """
    if pprint:
        print_listing_table(missions_to_table(missions, server_order=server_order), hide_order=MISSIONS_HIDE_ORDER)
    else:
        for mission in missions:
            print(mission.id)


def print_projects(projects: Sequence[Project], *, pprint: bool) -> None:
    """\
    prints the projects to stdout
    either using pprint or as a list for piping
    """
    if pprint:
        print_listing_table(projects_to_table(projects), hide_order=PROJECTS_HIDE_ORDER)
    else:
        for project in projects:
            print(project.id)


def print_file_info(file: File, *, pprint: bool) -> None:
    """\
    prints the file info to stdout
    either using pprint or as a list for piping
    """
    if pprint:
        table = file_info_table(file)
        Console().print(table)
    else:
        print(json.dumps(asdict(file), default=kleinkram_json_default))


def print_mission_info(mission: Mission, *, pprint: bool) -> None:
    """\
    prints the mission info to stdout
    either using pprint or as a list for piping
    """
    if pprint:
        Console().print(*mission_info_table(mission, print_metadata=True))
    else:
        print(json.dumps(asdict(mission), default=kleinkram_json_default))


def print_project_info(project: Project, *, pprint: bool) -> None:
    """\
    prints the project info to stdout
    either using pprint or as a list for piping
    """
    if pprint:
        Console().print(project_info_table(project))
    else:
        project_dict = asdict(project)
        # deprecated key, kept so that scripts parsing this output keep working until kleinkram 1.0.0
        project_dict["required_tags"] = project_dict["required_metadata_types"]
        print(json.dumps(project_dict, default=kleinkram_json_default))


# older servers spell the state `CANCELLED` (https://github.com/leggedrobotics/kleinkram/issues/2738)
CANCELED_EXECUTION_STATES = frozenset({"CANCELED", "CANCELLED"})
TERMINAL_EXECUTION_STATES = frozenset({"DONE", "FAILED", "UNPROCESSABLE"}) | CANCELED_EXECUTION_STATES


def _execution_status_text(execution: Execution) -> Text:
    """
    The status as a reader should see it: the lifecycle state, plus the verdict
    when the verdict says something the state does not.
    """
    if execution.severity == "WARNING":
        label = execution.state
        if execution.diagnostic_count:
            label = f"{execution.state} ({execution.diagnostic_count} warnings)"
        return Text(label, style="yellow")
    if execution.severity == "ERROR" or execution.state in ("FAILED", "UNPROCESSABLE"):
        if execution.failure_origin == "SYSTEM":
            return Text(f"{execution.state} (system)", style="red")
        return Text(execution.state, style="red")
    return Text(execution.state)


def executions_to_table(executions: Sequence[Execution]) -> Table:
    table = Table(title="executions", expand=True)
    table.add_column("project", overflow="fold")
    table.add_column("mission", overflow="fold")
    table.add_column("template", overflow="fold")
    table.add_column("execution id", no_wrap=True)
    table.add_column("status")
    table.add_column("created", overflow="fold")

    # order by created_at descending
    executions_sorted = sorted(executions, key=lambda r: r.created_at, reverse=True)

    for execution in executions_sorted:
        table.add_row(
            execution.project_name,
            execution.mission_name,
            execution.template_name,
            Text(str(execution.uuid), style="green"),
            _execution_status_text(execution),
            execution.created_at.strftime("%Y-%m-%d %H:%M"),
        )
    return table


def execution_info_table(execution: Execution) -> Table:
    table = Table("k", "v", title=f"execution info: {execution.uuid}", show_header=False)

    table.add_row("uuid", Text(str(execution.uuid), style="green"))
    table.add_row("template", execution.template_name)
    table.add_row("status", _execution_status_text(execution))
    if execution.state_cause:
        table.add_row("cause", execution.state_cause)
    if execution.failure_origin is not None:
        table.add_row("failed by", execution.failure_origin.lower())
    if execution.diagnostic_count:
        table.add_row("diagnostics", str(execution.diagnostic_count))
    table.add_row("project", execution.project_name)
    table.add_row("mission", execution.mission_name)
    table.add_row("created", str(execution.created_at))

    finished = str(execution.updated_at) if execution.updated_at else "N/A"
    table.add_row("updated", finished)

    return table


def print_executions_table(executions: Sequence[Execution], *, pprint: bool) -> None:
    """
    Prints the executions to stdout
    either using pprint or as a list for piping
    """
    if pprint:
        print_listing_table(executions_to_table(executions), hide_order=EXECUTIONS_HIDE_ORDER)
    else:
        for execution in executions:
            print(execution.uuid)


def print_execution_info(execution: Execution, *, pprint: bool) -> None:
    """
    Prints the execution info to stdout
    either using pprint or as JSON for piping
    """
    if pprint:
        Console().print(execution_info_table(execution))
    else:
        print(json.dumps(asdict(execution), default=kleinkram_json_default))


def diagnostics_to_table(diagnostics: Sequence[Diagnostic], *, truncated: bool) -> Table:
    table = Table(title="diagnostics", expand=True)
    table.add_column("severity")
    table.add_column("code", overflow="fold")
    table.add_column("file", overflow="fold")
    table.add_column("message", overflow="fold")
    table.add_column("count", justify="right")

    styles = {"ERROR": "red", "WARNING": "yellow", "INFO": "cyan"}
    for diagnostic in diagnostics:
        table.add_row(
            Text(diagnostic.severity, style=styles.get(diagnostic.severity, "")),
            diagnostic.code or "",
            diagnostic.file or "",
            diagnostic.message,
            str(diagnostic.count),
        )

    if truncated:
        table.add_row(*["..." for _ in range(len(table.columns))])
    return table


def print_diagnostics(diagnostics: Sequence[Diagnostic], *, truncated: bool, pprint: bool) -> None:
    """
    Prints the diagnostics an execution reported, either as a table or as JSON
    for piping.
    """
    if pprint:
        Console().print(diagnostics_to_table(diagnostics, truncated=truncated))
        if truncated:
            print(
                "this action reported more diagnostics than are kept; the list is truncated",
                file=sys.stderr,
            )
    else:
        print(
            json.dumps(
                [asdict(diagnostic) for diagnostic in diagnostics],
                default=kleinkram_json_default,
            )
        )


def triggers_to_table(triggers: Sequence[ActionTrigger]) -> Table:
    table = Table(title="action triggers", expand=True)
    table.add_column("uuid", style="green", no_wrap=True)
    table.add_column("name")
    table.add_column("template name")
    table.add_column("type")

    triggers_sorted = sorted(triggers, key=lambda r: r.name)

    for trigger in triggers_sorted:
        table.add_row(Text(str(trigger.uuid), style="green"), trigger.name, trigger.template_name, trigger.type)
    return table


def trigger_info_table(trigger: ActionTrigger) -> Table:
    table = Table("k", "v", title=f"action trigger info: {trigger.name}", show_header=False)

    table.add_row("name", trigger.name)
    table.add_row("description", trigger.description)
    table.add_row("uuid", Text(str(trigger.uuid), style="green"))
    table.add_row("mission uuid", Text(str(trigger.mission_uuid), style="green"))
    table.add_row("template name", trigger.template_name)
    table.add_row("template uuid", Text(str(trigger.template_uuid), style="green"))
    table.add_row("type", trigger.type)
    match trigger.config:
        case FileConfig(patterns=patterns, event=event):
            table.add_row("file trigger patterns", ", ".join(patterns))
            table.add_row("file trigger events", ", ".join(event))
        case TimeConfig(cron=cron):
            table.add_row("time trigger cron expression", cron)
        case WebhookConfig():
            curr_config = get_config()
            url = curr_config.endpoints[curr_config.selected_endpoint].api + f"/hooks/actions/{trigger.uuid}"
            table.add_row("webhook trigger url", url)
        case ActionCompletedConfig(upstream_template_uuid=upstream_template_uuid, states=states):
            table.add_row("runs after template uuid", Text(str(upstream_template_uuid), style="green"))
            table.add_row("runs after states", ", ".join(state.value for state in states))
    return table


def print_triggers_table(triggers: Sequence[ActionTrigger], *, pprint: bool) -> None:
    """
    Prints the action triggers to stdout
    either using pprint or as a list of UUIDs for piping
    """
    if pprint:
        print_listing_table(triggers_to_table(triggers), hide_order=TRIGGERS_HIDE_ORDER)
    else:
        for trigger in triggers:
            print(trigger.uuid)


def print_trigger_info(trigger: ActionTrigger, *, pprint: bool) -> None:
    """
    Prints the action trigger info to stdout
    either using pprint or as JSON for piping
    """
    if pprint:
        Console().print(trigger_info_table(trigger))
    else:
        print(json.dumps(asdict(trigger), default=kleinkram_json_default))


LOG_LEVEL_COLORS = {
    "DEBUG": typer.colors.CYAN,
    "INFO": typer.colors.GREEN,
    "WARNING": typer.colors.YELLOW,
    "ERROR": typer.colors.RED,
    "CRITICAL": typer.colors.BRIGHT_RED,
    "STDOUT": typer.colors.BRIGHT_BLACK,
    "STDERR": typer.colors.RED,
}


def pretty_print_log(entry: LogEntry) -> None:
    """
    Prints a single LogEntry object to the console with
    colors and standardized formatting.

    This version correctly handles carriage returns (from tqdm)
    and empty lines.
    """
    # Clean up the level name, just in case
    level = entry.level.upper().strip()
    color = LOG_LEVEL_COLORS.get(level, typer.colors.WHITE)
    timestamp_str = entry.timestamp.strftime("%Y-%m-%d %H:%M:%S")
    level_str = f"[{level.ljust(8)}]"
    message = entry.message.strip()

    if not message:
        return

    typer.secho(f"[{timestamp_str}] {level_str} ", fg=color, nl=False)
    typer.echo(message)


def print_execution_logs(logs: Sequence[LogEntry], *, pprint: bool) -> None:
    """
    Prints a sequence of LogEntry objects to the console.
    (This function is unchanged, as the logic is fully
    contained in pretty_print_log.)
    """
    if not logs:
        typer.secho("No logs found for this execution.", fg=typer.colors.YELLOW)
        return

    for log_entry in logs:
        if pprint:
            pretty_print_log(log_entry)
        else:
            typer.echo(f"[{log_entry.timestamp}] {log_entry.message}")


def _template_owner_text(template: ActionTemplate) -> str:
    if template.is_system:
        return "Kleinkram"
    if template.owner is None:
        # against backends without template ownership nothing is known
        return "admins" if template.visibility is not None else ""
    return template.owner


def action_templates_to_table(templates: Sequence[ActionTemplate]) -> Table:
    """Creates a rich Table for a list of ActionTemplates."""
    table = Table(title="Available Action Templates")

    table.add_column("Name", style="cyan", no_wrap=True)
    table.add_column("Version", style="blue")
    table.add_column("ID (UUID)", style="magenta", no_wrap=True)
    table.add_column("Owner")
    table.add_column("Visibility")
    table.add_column("Image Name", style="green")
    table.add_column("Command", style="cyan")

    for template in templates:
        uuid_text = Text(str(template.uuid), style="magenta")
        table.add_row(
            template.name,
            str(template.version),
            uuid_text,
            _template_owner_text(template),
            (template.visibility or "").lower(),
            template.image_name,
            template.command,
        )

    return table


def print_templates_table(templates: Sequence[ActionTemplate], *, pprint: bool) -> None:
    """
    Prints the action templates to stdout
    either using rich or as a simple list of IDs for piping.
    """
    if not templates:
        typer.echo("No action templates found.")
        return

    if pprint:
        print_listing_table(action_templates_to_table(templates), hide_order=TEMPLATES_HIDE_ORDER)
    else:
        for template in templates:
            print(template.uuid)


def generate_live_layout(execution_details: Execution) -> Group:
    verbose = get_shared_state().verbose

    # Calculate elapsed time
    if execution_details.updated_at:
        elapsed = execution_details.updated_at - execution_details.created_at
    else:
        elapsed = datetime.now(timezone.utc) - execution_details.created_at

    elapsed_seconds = int(elapsed.total_seconds())
    hours, remainder = divmod(elapsed_seconds, 3600)
    minutes, seconds = divmod(remainder, 60)
    elapsed_str = f"{hours}:{minutes:02}:{seconds:02}"

    state_upper = execution_details.state.upper()

    if state_upper == "DONE":
        status_color = "green"
        icon = Text("[✔]", style="green")
        state_text = "DONE"
    elif state_upper in {"FAILED", "UNPROCESSABLE"}:
        status_color = "red"
        icon = Text("[✘]", style="red")
        state_text = f"{execution_details.state}"
    elif state_upper in CANCELED_EXECUTION_STATES:
        status_color = "bright_black"
        icon = Text("[-]", style="bright_black")
        state_text = f"{execution_details.state}"
    else:
        status_color = "yellow"
        icon = Spinner("dots", style="blue")
        state_text = f"{execution_details.state}"

    header_text = Text()
    header_text.append(f"Running Execution {execution_details.uuid} ", style="bold")
    header_text.append(f"{elapsed_str} ", style="dim")
    header_text.append(f"({state_text})", style=status_color)

    header_table = Table.grid(padding=(0, 1))
    header_table.add_column()
    header_table.add_column()
    header_table.add_row(icon, header_text)

    logs_text = Text()
    last_logs = execution_details.logs[-20:]
    if not last_logs:
        logs_text.append(" => ", style="blue")
        if state_upper in TERMINAL_EXECUTION_STATES:
            logs_text.append("No logs produced.", style="dim")
        else:
            logs_text.append("Waiting for logs...", style="dim")
    else:
        for i, log in enumerate(last_logs):
            logs_text.append(" => ", style="blue")

            if verbose:
                level = log.level.upper().strip()
                color = LOG_LEVEL_COLORS.get(level, "white")
                timestamp_str = log.timestamp.strftime("%Y-%m-%d %H:%M:%S")
                level_str = f"[{level.ljust(8)}]"
                logs_text.append(f"[{timestamp_str}] {level_str} ", style=str(color))

            logs_text.append(log.message.strip())
            if i < len(last_logs) - 1:
                logs_text.append("\n")

    return Group(header_table, logs_text)


def follow_execution_logs(client: AuthenticatedClient, execution_uuid: UUID) -> int:
    """
    Polls the API for execution details and prints new logs as they arrive.

    Returns:
        An exit code (0 for success, 1 for failure).
    """
    typer.echo(f"Following logs for execution {execution_uuid}...")

    current_execution_state = None
    exit_code = 0  # Assume success

    try:
        with Live(refresh_per_second=10) as live:
            while current_execution_state not in TERMINAL_EXECUTION_STATES:
                try:
                    execution_details: Execution = kleinkram.api.routes.get_execution(client, execution_uuid)
                    current_execution_state = execution_details.state.upper()

                    live.update(generate_live_layout(execution_details), refresh=True)

                    if current_execution_state in TERMINAL_EXECUTION_STATES:
                        if current_execution_state != "DONE":
                            exit_code = 1  # Set failure exit code
                        break

                    time.sleep(1)  # Poll every 1 seconds for a more responsive timer

                except kleinkram.errors.ExecutionNotFound:
                    time.sleep(1)
                except httpx.HTTPStatusError:
                    time.sleep(3)  # Wait longer on API errors
                except httpx.RequestError as e:
                    # Catch raw socket errors (like Connection reset by peer)
                    err_msg = Text(f"\nConnection lost. Please check your network and try again. ({e})", style="red")
                    live.console.print(err_msg)
                    time.sleep(3)

        # After the Live block finishes, print the final state clearly
        try:
            execution_details: Execution = kleinkram.api.routes.get_execution(client, execution_uuid)
            state_upper = execution_details.state.upper()

            has_warnings = False
            for log in execution_details.logs:
                if "CORRUPTED" in log.message.upper() or log.level.upper() in {"WARN", "WARNING", "ERROR"}:
                    has_warnings = True
                    break

            if state_upper == "DONE" and has_warnings:
                color = typer.colors.YELLOW
                state_display = "DONE (Completed with Warnings)"
            elif state_upper == "DONE":
                color = typer.colors.GREEN
                state_display = "DONE"
            else:
                color = typer.colors.RED
                state_display = execution_details.state

            state_cause_str = f" ({execution_details.state_cause})" if execution_details.state_cause else ""
            typer.secho(
                f"\nExecution finished with state: {state_display}{state_cause_str}",
                fg=color,
            )
        except httpx.HTTPStatusError as e:
            typer.secho(f"\nFailed to fetch final execution details (API error): {e}", fg=typer.colors.RED)
        except httpx.RequestError as e:
            typer.secho(f"\nFailed to fetch final execution details (network error): {e}", fg=typer.colors.RED)
        except Exception as e:
            typer.secho(f"\nFailed to fetch final execution details: {e}", fg=typer.colors.RED)

    except KeyboardInterrupt:
        typer.secho(
            f"\nStopped following logs. Execution {execution_uuid} is still processing.",
            fg=typer.colors.YELLOW,
        )
        # Return 0, as the command itself wasn't a failure
        return 0

    return exit_code
