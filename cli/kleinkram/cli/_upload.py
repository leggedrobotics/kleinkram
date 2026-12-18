from __future__ import annotations

from pathlib import Path
from typing import List
from typing import Optional

import typer

import kleinkram.core
import kleinkram.utils
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.file_transfer import UPLOAD_WORKERS
from kleinkram.api.file_transfer import UploadResult
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.cli._context import OPTIONS_ANYWHERE
from kleinkram.cli._deprecation import warn_deprecated
from kleinkram.cli._exit_codes import EXIT_INCOMPLETE
from kleinkram.cli._exit_codes import EXIT_INTERRUPTED
from kleinkram.cli._exit_codes import print_errors_only
from kleinkram.cli._file_expansion import expand_file_args
from kleinkram.cli._file_validator import FileValidator
from kleinkram.cli._file_validator import _report_skipped_files
from kleinkram.cli._metadata import meta_option
from kleinkram.cli._metadata import resolve_metadata
from kleinkram.cli._progress import run_interruptible
from kleinkram.cli._progress import transfer_progress
from kleinkram.config import get_shared_state
from kleinkram.errors import MissionNotFound
from kleinkram.printing import print_upload_plan
from kleinkram.utils import SUPPORT_FILE_TYPES
from kleinkram.utils import format_bytes
from kleinkram.utils import split_args

HELP = """\
Upload files to kleinkram.
"""

upload_typer = typer.Typer(
    name="upload",
    no_args_is_help=True,
    invoke_without_command=True,
    help=HELP,
    context_settings=OPTIONS_ANYWHERE,
)


def _build_mission_query(mission: str, project: Optional[str]) -> MissionQuery:
    """Constructs the MissionQuery object from CLI args."""
    mission_ids, mission_patterns = split_args([mission])
    project_ids, project_patterns = split_args([project] if project else [])

    project_query = ProjectQuery(ids=project_ids, patterns=project_patterns)
    return MissionQuery(
        ids=mission_ids,
        patterns=mission_patterns,
        project_query=project_query,
    )


def _handle_no_files_to_upload(original_count: int, uploaded_count: int) -> None:
    """Checks if any files are left to upload and exits if not."""
    if uploaded_count > 0:
        return

    if original_count > 0:
        typer.echo(
            typer.style("All paths were skipped. No files to upload.", fg=typer.colors.RED),
            err=True,
        )
    else:
        typer.echo(typer.style("No files provided to upload.", fg=typer.colors.RED), err=True)
    raise typer.Exit(code=EXIT_INCOMPLETE)


def _report_existing_files(result: UploadResult) -> None:
    """\
    files the server skipped because their name is taken in the mission are
    only fine if they are the same file; say so loudly when they are not
    """
    if result.conflicts:
        typer.echo(
            typer.style(
                f"\n{len(result.conflicts)} file(s) were NOT uploaded: a different file with the same name "
                "is already in the mission:",
                fg=typer.colors.RED,
                bold=True,
            ),
            err=True,
        )
        for path in result.conflicts:
            typer.echo(f"  {path}", err=True)
        typer.echo(
            "Upload them as new versions with --new-version, or rename the local file(s) and upload again.",
            err=True,
        )
    if result.unchecked:
        typer.echo(
            typer.style(
                f"\n{len(result.unchecked)} file(s) were skipped because a file with the same name is in the mission, "
                "but the content could not be compared (the file in the mission is not processed yet, "
                "or the mission could not be read):",
                fg=typer.colors.YELLOW,
            ),
            err=True,
        )
        for path in result.unchecked:
            typer.echo(f"  {path}", err=True)
        typer.echo("Run `klein verify` later to compare them.", err=True)


@upload_typer.callback()
def upload(
    files: List[str] = typer.Argument(
        help="files, directories (with --recursive) or quoted glob patterns such as '**/*.mcap'"
    ),
    project: Optional[str] = typer.Option(None, "--project", "-p", help="project id or name"),
    mission: str = typer.Option(..., "--mission", "-m", help="mission id or name"),
    create: bool = typer.Option(False, help="create mission if it does not exist"),
    metadata: Optional[str] = typer.Option(
        None, help="path to metadata file (json or yaml), for the mission that --create creates"
    ),
    meta: Optional[List[str]] = meta_option(),
    fix_filenames: bool = typer.Option(
        False,
        help="fix filenames before upload, this does not change the filenames locally",
    ),
    skip: bool = typer.Option(
        False,
        "--skip",
        "-s",
        help="skip unsupported file types, badly named files, or directories instead of erroring",
    ),
    recursive: bool = typer.Option(
        False,
        "--recursive",
        "-r",
        help="include all supported files in the given directories and their subdirectories",
    ),
    ignore_missing_metadata: bool = typer.Option(False, help="ignore missing required metadata"),
    new_version: bool = typer.Option(
        False,
        "--new-version",
        help="upload files that exist with different content as a new version instead of skipping them",
    ),
    dry_run: bool = typer.Option(
        False,
        "--dry-run",
        help="show which files would be uploaded under which name, without uploading or creating anything",
    ),
    workers: int = typer.Option(
        UPLOAD_WORKERS,
        "--workers",
        "-j",
        min=1,
        help="files uploaded at once",
    ),
    ignore_missing_tags: Optional[bool] = typer.Option(None, "--ignore-missing-tags/--no-ignore-missing-tags", hidden=True),
) -> None:
    if ignore_missing_tags is not None:
        warn_deprecated(
            "--ignore-missing-tags/--no-ignore-missing-tags", "--ignore-missing-metadata/--no-ignore-missing-metadata"
        )
        ignore_missing_metadata = ignore_missing_tags

    metadata_dct = resolve_metadata(metadata, meta)
    original_file_paths = expand_file_args(files, recursive=recursive, suffixes=SUPPORT_FILE_TYPES)
    mission_query = _build_mission_query(mission, project)

    validator = FileValidator(
        skip=skip,
        fix_filenames=fix_filenames,
    )

    # This function will raise an error if skip=False and a file is invalid
    files_to_upload = validator.filter_files(original_file_paths)

    _report_skipped_files(validator.skipped_files)

    _handle_no_files_to_upload(original_count=len(original_file_paths), uploaded_count=len(files_to_upload))

    verbose = get_shared_state().verbose

    if dry_run:
        plan = kleinkram.core.plan_upload(
            client=AuthenticatedClient(),
            query=mission_query,
            file_paths=files_to_upload,
            create=create,
            fix_filenames=fix_filenames,
            metadata=metadata_dct,
            ignore_missing_metadata=ignore_missing_metadata,
            new_version=new_version,
        )
        print_upload_plan(plan, pprint=verbose)
        return

    try:
        if verbose:
            with transfer_progress("Uploading files", total=len(files_to_upload)) as cbs:
                result, interrupted = run_interruptible(
                    lambda: kleinkram.core.upload(
                        client=AuthenticatedClient(),
                        query=mission_query,
                        file_paths=files_to_upload,
                        create=create,
                        fix_filenames=fix_filenames,
                        metadata=metadata_dct,
                        ignore_missing_metadata=ignore_missing_metadata,
                        new_version=new_version,
                        workers=workers,
                        on_overall_progress_cb=cbs.on_overall_progress,
                        on_file_start_cb=cbs.on_file_start,
                        on_file_progress_cb=cbs.on_file_progress,
                        on_message_cb=cbs.on_message,
                    )
                )

            # Print summary after progress context closes
            avg_speed = result.total_bytes / result.elapsed_seconds if result.elapsed_seconds > 0 else 0
            typer.echo(f"\nUpload took {result.elapsed_seconds:.2f} seconds")
            typer.echo(f"Total uploaded: {format_bytes(result.total_bytes)}")
            typer.echo(f"Average speed: {format_bytes(avg_speed, speed=True)}")
            if result.failed > 0 or result.canceled > 0:
                parts = [f"Uploaded {result.uploaded} files"]
                if result.skipped > 0:
                    parts.append(f"{result.skipped} skipped")
                if result.canceled > 0:
                    parts.append(f"{result.canceled} canceled")
                if result.failed > 0:
                    parts.append(f"{result.failed} failed")
                typer.echo(
                    typer.style(
                        f"\n{', '.join(parts)}",
                        fg=typer.colors.YELLOW if result.failed == 0 else typer.colors.RED,
                    ),
                    err=True,
                )
            else:
                parts = [f"Uploaded {result.uploaded} files"]
                if result.skipped > 0:
                    parts.append(f"{result.skipped} skipped")
                typer.echo(f"\n{', '.join(parts)}")
        else:
            # No verbose: no progress bars, but every problem still gets a line on stderr
            result, interrupted = run_interruptible(
                lambda: kleinkram.core.upload(
                    client=AuthenticatedClient(),
                    query=mission_query,
                    file_paths=files_to_upload,
                    create=create,
                    fix_filenames=fix_filenames,
                    metadata=metadata_dct,
                    ignore_missing_metadata=ignore_missing_metadata,
                    new_version=new_version,
                    workers=workers,
                    on_message_cb=print_errors_only,
                )
            )
            if result.failed > 0 or result.canceled > 0:
                parts = [f"Uploaded {result.uploaded} file(s)"]
                if result.skipped > 0:
                    parts.append(f"{result.skipped} skipped")
                if result.canceled > 0:
                    parts.append(f"{result.canceled} canceled")
                if result.failed > 0:
                    parts.append(f"{result.failed} failed")
                typer.echo(
                    typer.style(
                        f"\n{', '.join(parts)}.",
                        fg=typer.colors.YELLOW if result.failed == 0 else typer.colors.RED,
                    ),
                    err=True,
                )
            else:
                parts = [f"Uploaded {result.uploaded} file(s)"]
                if result.skipped > 0:
                    parts.append(f"{result.skipped} skipped")
                typer.echo(
                    typer.style(
                        f"\n{', '.join(parts)}.",
                        fg=typer.colors.GREEN,
                    )
                )

    except MissionNotFound as e:
        if not create and e.advice is None:
            e.advice = "Add `--create` to create it."
        raise

    else:
        if interrupted:
            raise typer.Exit(code=EXIT_INTERRUPTED)
        _report_existing_files(result)
        # every requested file must be in the mission: uploaded now, or already there unchanged
        if result.failed or result.conflicts or result.unchecked:
            raise typer.Exit(code=EXIT_INCOMPLETE)
