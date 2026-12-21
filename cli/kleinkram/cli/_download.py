from __future__ import annotations

import logging
from datetime import datetime
from datetime import timedelta
from datetime import timezone
from pathlib import Path
from typing import List
from typing import Optional

import dateutil.parser
import typer

import kleinkram.core
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.file_transfer import DOWNLOAD_CONNECTIONS
from kleinkram.api.file_transfer import DOWNLOAD_STATES_NOT_DONE
from kleinkram.api.file_transfer import DownloadResult
from kleinkram.api.file_transfer import DownloadState
from kleinkram.api.file_transfer import McapSlice
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.cli._context import OPTIONS_ANYWHERE
from kleinkram.cli._exit_codes import EXIT_INCOMPLETE
from kleinkram.cli._exit_codes import EXIT_INTERRUPTED
from kleinkram.cli._exit_codes import print_errors_only
from kleinkram.cli._progress import run_interruptible
from kleinkram.cli._progress import transfer_progress
from kleinkram.config import get_shared_state
from kleinkram.utils import format_bytes
from kleinkram.utils import split_args

logger = logging.getLogger(__name__)

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _parse_log_time(value: Optional[str], flag: str) -> Optional[int]:
    """Parse a slice bound into MCAP log time (nanoseconds since the epoch).

    Accepts an ISO 8601 timestamp, which is what `klein file info` prints, or a
    raw nanosecond count for callers that already have one.
    """
    if value is None:
        return None

    if value.isdigit():
        return int(value)

    try:
        parsed = dateutil.parser.isoparse(value)
    except ValueError as e:
        raise typer.BadParameter(
            f"{flag} must be an ISO 8601 timestamp (e.g. 2026-09-18T08:08:28Z) "
            f"or nanoseconds since the epoch, got {value!r}"
        ) from e

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    # Integer arithmetic: a float timestamp cannot hold nanoseconds since the
    # epoch exactly, and would shift a bound by a few hundred nanoseconds.
    return (parsed - _EPOCH) // timedelta(microseconds=1) * 1_000


HELP = """\
Download files from kleinkram.

Passing --topics, --start-time or --end-time downloads only part of each .mcap, \
using the file's own index to fetch only the selected messages (or, for \
compressed chunks, only the chunks holding them). Files that are not .mcap \
cannot be sliced and are skipped.

--attachments also saves the files embedded in each .mcap into a folder \
<name>_attachments next to it; --attachments-only saves only that folder. \
Attachments are read from the recording on their own, without its messages.
"""


def _count_not_done(result: DownloadResult) -> int:
    """files that did not end up locally as requested: failures and the skips in `DOWNLOAD_STATES_NOT_DONE`"""
    return (
        result.failed
        + result.attachments_not_done
        + sum(result.state_counts.get(state, 0) for state in DOWNLOAD_STATES_NOT_DONE)
    )


def _echo_file_summary(result: DownloadResult) -> None:
    typer.echo(
        "Summary: "
        f"{result.state_counts.get(DownloadState.DOWNLOADED_OK, 0)} downloaded OK, "
        f"{result.state_counts.get(DownloadState.DOWNLOADED_PARTIAL, 0)} downloaded partially, "
        f"{result.state_counts.get(DownloadState.SKIPPED_NOT_SLICEABLE, 0)} skipped not sliceable, "
        f"{result.state_counts.get(DownloadState.SKIPPED_SLICE_EXISTS, 0)} skipped slice target exists, "
        f"{result.state_counts.get(DownloadState.DOWNLOADED_CORRUPTED, 0)} downloaded corrupted, "
        f"{result.state_counts.get(DownloadState.OVERWRITTEN_OK, 0)} overwritten OK, "
        f"{result.state_counts.get(DownloadState.OVERWRITTEN_CORRUPTED, 0)} overwritten corrupted, "
        f"{result.state_counts.get(DownloadState.SKIPPED_OK, 0)} skipped already-present, "
        f"{result.state_counts.get(DownloadState.SKIPPED_UNVERIFIED, 0)} skipped already-present (size only), "
        f"{result.state_counts.get(DownloadState.SKIPPED_CORRUPTED, 0)} skipped corrupted (blocked), "
        f"{result.state_counts.get(DownloadState.SKIPPED_CORRUPTED_LOCAL_OK, 0)} skipped corrupted (already present), "
        f"{result.state_counts.get(DownloadState.SKIPPED_CORRUPTED_LOCAL_UNVERIFIED, 0)} skipped corrupted "
        "(already present, size only), "
        f"{result.state_counts.get(DownloadState.SKIPPED_INVALID_HASH, 0)} skipped hash mismatch, "
        f"{result.state_counts.get(DownloadState.SKIPPED_FILE_SIZE_MISMATCH, 0)} skipped size mismatch, "
        f"{result.state_counts.get(DownloadState.SKIPPED_INVALID_REMOTE_STATE, 0)} skipped invalid remote state, "
        f"{result.state_counts.get(DownloadState.DOWNLOADED_INVALID_HASH, 0)} discarded after hash mismatch, "
        f"{result.state_counts.get(DownloadState.CANCELED, 0)} canceled, "
        f"{result.failed} failed"
    )


def _attachments_summary(result: DownloadResult) -> str:
    text = f"Saved {result.attachments_saved} attachment(s)"
    if result.attachments_present:
        text += f", {result.attachments_present} already present"
    if result.attachments_not_done:
        text += f", {result.attachments_not_done} NOT saved"
    return text


download_typer = typer.Typer(
    name="download",
    no_args_is_help=True,
    invoke_without_command=True,
    help=HELP,
    context_settings=OPTIONS_ANYWHERE,
)


@download_typer.callback()
def download(
    files: Optional[List[str]] = typer.Argument(None, help="file names, ids or patterns"),
    projects: Optional[List[str]] = typer.Option(None, "--project", "-p", help="project names, ids or patterns"),
    missions: Optional[List[str]] = typer.Option(None, "--mission", "-m", help="mission names, ids or patterns"),
    dest: str = typer.Option(prompt="destination", help="local path to save the files"),
    nested: bool = typer.Option(False, help="save files in nested directories, project-name/mission-name"),
    overwrite: bool = typer.Option(
        False,
        help="overwrite files if they already exist and don't match the file size or file hash",
    ),
    include_corrupt_files: bool = typer.Option(
        False,
        help="download files marked as CORRUPTED (potentially dangerous, use with caution)",
    ),
    yes: bool = typer.Option(
        False,
        "--yes",
        "-y",
        help="skip all confirmation prompts",
    ),
    allow_corrupt: bool = typer.Option(
        False,
        "--allow-corrupt",
        help="skip confirmation prompt for downloading files marked as CORRUPTED",
    ),
    create_dirs: bool = typer.Option(
        False,
        "--create-dirs",
        help="create missing destination directories without prompting",
    ),
    topics: Optional[List[str]] = typer.Option(
        None,
        "--topics",
        help="only keep these topics (.mcap only); repeatable",
    ),
    start_time: Optional[str] = typer.Option(
        None,
        "--start-time",
        help="drop messages logged before this time: ISO 8601 (UTC if no zone) or epoch nanoseconds (.mcap only)",
    ),
    end_time: Optional[str] = typer.Option(
        None,
        "--end-time",
        help="drop messages logged at or after this time: ISO 8601 (UTC if no zone) or epoch nanoseconds (.mcap only)",
    ),
    attachments: bool = typer.Option(
        False,
        "--attachments",
        help="also save the attachments of each .mcap into a <name>_attachments folder next to it",
    ),
    attachments_only: bool = typer.Option(
        False,
        "--attachments-only",
        help="save only the attachments of each .mcap into <name>_attachments, not the file itself",
    ),
    concurrency: int = typer.Option(
        DOWNLOAD_CONNECTIONS,
        "--concurrency",
        min=1,
        help="parallel connections to the storage server, shared by all files",
    ),
) -> None:
    if include_corrupt_files:
        typer.secho(
            "Warning: --include-corrupt-files enables downloading files marked as CORRUPTED. "
            "These files may be harmful. Do not execute or open them blindly.",
            fg=typer.colors.YELLOW,
            err=True,
        )
        if not (yes or allow_corrupt):
            typer.confirm("Do you want to continue? You can use --yes or --allow-corrupt to skip this prompt.", abort=True)

    parsed_start = _parse_log_time(start_time, "--start-time")
    parsed_end = _parse_log_time(end_time, "--end-time")
    if parsed_start is not None and parsed_end is not None and parsed_end <= parsed_start:
        raise typer.BadParameter("--end-time must be after --start-time")

    mcap_slice = McapSlice(
        topics=tuple(topics) if topics else None,
        start_time=parsed_start,
        end_time=parsed_end,
    )

    if attachments_only and mcap_slice:
        raise typer.BadParameter("--attachments-only downloads no messages; drop --topics, --start-time and --end-time")

    if mcap_slice:
        # Messages can only be addressed one by one in uncompressed chunks. In a
        # compressed file every chunk holding a wanted topic is fetched whole,
        # which without a time window is usually most of the file.
        if mcap_slice.topics and mcap_slice.start_time is None and mcap_slice.end_time is None:
            typer.secho(
                "Note: --topics without a time window only transfers less for .mcap files with "
                "uncompressed chunks; compressed chunks are fetched whole. "
                "Add --start-time/--end-time to bound the transfer.",
                fg=typer.colors.YELLOW,
                err=True,
            )

        typer.secho(
            "Partial download: only .mcap files will be downloaded, and only in part.",
            fg=typer.colors.YELLOW,
            err=True,
        )

    # create destination directory
    dest_dir = Path(dest)
    if not dest_dir.exists():
        if not (yes or create_dirs):
            typer.confirm(
                f"Destination {dest_dir} does not exist. Create it? You can use --yes or --create-dirs to skip this prompt.",
                abort=True,
            )
    dest_dir.mkdir(parents=True, exist_ok=True)

    # get file query
    file_ids, file_patterns = split_args(files or [])
    mission_ids, mission_patterns = split_args(missions or [])
    project_ids, project_patterns = split_args(projects or [])

    project_query = ProjectQuery(patterns=project_patterns, ids=project_ids)
    mission_query = MissionQuery(
        patterns=mission_patterns,
        ids=mission_ids,
        project_query=project_query,
    )
    file_query = FileQuery(patterns=file_patterns, ids=file_ids, mission_query=mission_query)

    verbose = get_shared_state().verbose

    if verbose:
        # We don't know total file count upfront (core.download resolves the query),
        # so we use an indeterminate overall task (total=None)
        with transfer_progress("Downloading files", total=None) as cbs:
            result, interrupted = run_interruptible(
                lambda: kleinkram.core.download(
                    client=AuthenticatedClient(),
                    query=file_query,
                    allow_corrupt_files=include_corrupt_files,
                    base_dir=dest_dir,
                    nested=nested,
                    overwrite=overwrite,
                    mcap_slice=mcap_slice if mcap_slice else None,
                    attachments=attachments,
                    attachments_only=attachments_only,
                    concurrency=concurrency,
                    on_overall_progress_cb=cbs.on_overall_progress,
                    on_file_start_cb=cbs.on_file_start,
                    on_file_progress_cb=cbs.on_file_progress,
                    on_message_cb=cbs.on_message,
                )
            )

        # Print summary
        avg_speed = result.total_bytes / result.elapsed_seconds if result.elapsed_seconds > 0 else 0
        typer.echo(f"\nDownload took {result.elapsed_seconds:.2f} seconds")
        label = "Total transferred" if mcap_slice else "Total downloaded/verified"
        typer.echo(f"{label}: {format_bytes(result.total_bytes)}")
        typer.echo(f"Average speed: {format_bytes(avg_speed, speed=True)}")
        if not attachments_only:
            _echo_file_summary(result)
        if attachments or attachments_only:
            typer.echo(_attachments_summary(result))
        not_done = _count_not_done(result)
        if not_done and not interrupted:
            typer.echo(
                typer.style(
                    f"\n{not_done} file(s) were NOT downloaded as requested, see the messages above.",
                    fg=typer.colors.RED,
                ),
                err=True,
            )
    else:
        # No verbose: no progress bars, but every problem still gets a line on stderr
        result, interrupted = run_interruptible(
            lambda: kleinkram.core.download(
                client=AuthenticatedClient(),
                query=file_query,
                allow_corrupt_files=include_corrupt_files,
                base_dir=dest_dir,
                nested=nested,
                overwrite=overwrite,
                mcap_slice=mcap_slice if mcap_slice else None,
                attachments=attachments,
                attachments_only=attachments_only,
                concurrency=concurrency,
                on_message_cb=print_errors_only,
            )
        )

        downloaded = (
            result.state_counts.get(DownloadState.DOWNLOADED_OK, 0)
            + result.state_counts.get(DownloadState.DOWNLOADED_PARTIAL, 0)
            + result.state_counts.get(DownloadState.DOWNLOADED_CORRUPTED, 0)
            + result.state_counts.get(DownloadState.OVERWRITTEN_OK, 0)
            + result.state_counts.get(DownloadState.OVERWRITTEN_CORRUPTED, 0)
        )
        present = result.state_counts.get(DownloadState.SKIPPED_OK, 0) + result.state_counts.get(
            DownloadState.SKIPPED_CORRUPTED_LOCAL_OK, 0
        )
        present_size_only = result.state_counts.get(DownloadState.SKIPPED_UNVERIFIED, 0) + result.state_counts.get(
            DownloadState.SKIPPED_CORRUPTED_LOCAL_UNVERIFIED, 0
        )
        canceled = result.state_counts.get(DownloadState.CANCELED, 0)
        not_done = _count_not_done(result)
        parts = [] if attachments_only else [f"Downloaded {downloaded} file(s)"]
        if attachments or attachments_only:
            parts.append(_attachments_summary(result))
        if present > 0:
            parts.append(f"{present} already present")
        if present_size_only > 0:
            parts.append(f"{present_size_only} already present (size only)")
        if not_done > 0 or canceled > 0:
            if not_done > 0:
                parts.append(f"{not_done} NOT downloaded")
            if canceled > 0:
                parts.append(f"{canceled} canceled")
            typer.echo(
                typer.style(
                    f"\n{', '.join(parts)}.",
                    fg=typer.colors.RED if not_done else typer.colors.YELLOW,
                ),
                err=True,
            )
        else:
            typer.echo(typer.style(f"\n{', '.join(parts)}.", fg=typer.colors.GREEN))

    if interrupted:
        raise typer.Exit(code=EXIT_INTERRUPTED)
    if _count_not_done(result):
        raise typer.Exit(code=EXIT_INCOMPLETE)
