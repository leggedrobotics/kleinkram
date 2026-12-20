"""
this file contains the main functionality of kleinkram cli

- download
- upload
- verify
- update_file
- update_mission
- update_project
- delete_files
- delete_mission
- delete_project
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import tarfile
import tempfile
import time
import warnings
from datetime import datetime
from pathlib import Path
from typing import Any
from typing import Collection
from typing import Dict
from typing import Iterator
from typing import List
from typing import Mapping
from typing import Optional
from typing import Sequence
from typing import Tuple
from typing import Union
from uuid import UUID
from uuid import uuid4

import httpx
from tqdm import tqdm

import kleinkram.api.file_transfer
import kleinkram.api.mcap_summary
import kleinkram.api.routes
import kleinkram.errors
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.file_transfer import OnFileProgressCb
from kleinkram.api.file_transfer import OnFileStartCb
from kleinkram.api.file_transfer import OnMessageCb
from kleinkram.api.file_transfer import OnOverallProgressCb
from kleinkram.api.query import ExecutionQuery
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.api.query import TriggerQuery
from kleinkram.api.query import check_mission_query_is_creatable
from kleinkram.api.query import describe_file_query
from kleinkram.errors import InvalidFileQuery
from kleinkram.errors import MissionNotFound
from kleinkram.errors import TemplateNotFound
from kleinkram.errors import transfer_interrupted
from kleinkram.models import ActionCompletedConfig
from kleinkram.models import ArtifactState
from kleinkram.models import Diagnostic
from kleinkram.models import File
from kleinkram.models import FileConfig
from kleinkram.models import FileState
from kleinkram.models import FileVerificationStatus
from kleinkram.models import MetadataPayloadValue
from kleinkram.models import MetadataValue
from kleinkram.models import MetadataValueType
from kleinkram.models import PlannedUpload
from kleinkram.models import TimeConfig
from kleinkram.models import TriggerConfig
from kleinkram.models import TriggerType
from kleinkram.models import UploadAction
from kleinkram.models import UploadPlan
from kleinkram.models import WebhookConfig
from kleinkram.naming import (  # noqa: F401 (part of the public interface of core)
    NAME_MAX_LENGTH,
)
from kleinkram.naming import NAME_MIN_LENGTH  # noqa: F401
from kleinkram.naming import NAME_REGEX  # noqa: F401
from kleinkram.naming import SCRIPT_FILENAME_PATTERN
from kleinkram.naming import get_name_validation_error
from kleinkram.naming import suggest_name  # noqa: F401
from kleinkram.utils import b64_md5
from kleinkram.utils import check_file_paths
from kleinkram.utils import close_matches
from kleinkram.utils import file_paths_from_files
from kleinkram.utils import get_filename_map
from kleinkram.utils import get_verify_filename_map
from kleinkram.utils import is_valid_uuid4
from kleinkram.utils import split_args

logger = logging.getLogger(__name__)

# naming rules (projects, missions, templates, triggers, files): see `kleinkram/naming.py`
# same limit as the server
PROJECT_README_MAX_LENGTH = 256 * 1024
DOCKER_IMAGE_REGEX = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._\-/]*(?::[a-zA-Z0-9._\-]+)?(?:@sha256:[a-fA-F0-9]{64})?$")
DOCKER_IMAGE_MAX_LENGTH = 256
DOCKER_HUB_NAMESPACE_REGEX = re.compile(r"^[a-z0-9]+(?:[_-]+[a-z0-9]+)*$")
ALLOWED_ACCESS_RIGHTS = {0, 10, 20, 30}  # READ  # CREATE  # WRITE  # DELETE

COPY_POLL_MIN_SECONDS = 1.0
COPY_POLL_MAX_SECONDS = 10.0
# files asked for in one request; also keeps each answer on a single page
COPY_POLL_BATCH_SIZE = 100
# polls that may fail in a row while the server is away
COPY_POLL_MAX_ERRORS = 5


def _extraction_folder_name(archive_path: str) -> str:
    return os.path.basename(archive_path).removesuffix(".tar.gz")


def _extraction_path(archive_path: str) -> str:
    parent_dir = os.path.dirname(os.path.abspath(archive_path))
    return os.path.join(parent_dir, _extraction_folder_name(archive_path))


def _remove_path(path: str) -> None:
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path)
    else:
        os.remove(path)


def download_artifact(
    *,
    client: AuthenticatedClient,
    execution_id: UUID,
    output_dir: Optional[str] = None,
    filename: Optional[str] = None,
    extract: bool = False,
    overwrite: bool = False,
    verbose: bool = False,
) -> str:
    """
    Download the artifacts (.tar.gz) for a finished execution.

    Args:
        execution_id: The ID of the execution to download artifacts for.
        output_dir: Directory to save the artifacts to (optional).
        filename: Custom filename for the downloaded artifact (optional, must end with .tar.gz).
        extract: Extract the archive into a folder named after it, next to the archive.
        overwrite: Replace that folder if it already exists; otherwise raise FileExistsError.
        verbose: Print progress and extraction info.

    Returns:
        The path where the artifact was saved (or extracted).
    """

    # Fetch Execution Details
    execution = kleinkram.api.routes.get_execution(client, execution_id=execution_id)

    if execution.artifact_state == ArtifactState.EXPIRED:
        raise ValueError(f"Artifacts for execution {execution_id} have expired and therefore been deleted.")

    if not execution.artifact_url:
        raise ValueError(f"No artifacts found for execution {execution_id}. The execution might not be finished yet.")

    if not execution.artifact_size:
        raise ValueError(
            f"Artifact size is missing, empty, or corrupted for execution {execution_id}, cannot proceed with download."
        )

    if verbose:
        print(f"Downloading artifacts for execution {execution_id}...")

    if filename:
        if not filename.endswith(".tar.gz"):
            raise ValueError(f"Filename must end with .tar.gz, got: {filename}")
        if extract and _extraction_folder_name(filename) in ("", ".", ".."):
            raise ValueError(f"Filename must have a name before .tar.gz to extract into, got: {filename}")

    if not filename:
        filename = f"{execution.template_name}-{execution_id}.tar.gz"

    if output_dir and not os.path.isdir(output_dir):
        raise ValueError(f"Output directory {output_dir} does not exist or is not a directory.")

    filepath = Path(os.path.join(output_dir, filename) if output_dir else filename)
    extract_path = _extraction_path(str(filepath))

    # checked before the download so that a name clash costs no transfer
    if extract and not overwrite and os.path.lexists(extract_path):
        raise FileExistsError(
            f"{extract_path} already exists; remove it, choose another filename or pass overwrite to replace it."
        )

    if verbose:
        print(f"Artifact size: {execution.artifact_size} bytes")
        print(f"Saving artifact to: {filepath}...")

    # Download the file using _url_download
    kleinkram.api.file_transfer._url_download(
        url=execution.artifact_url,
        path=filepath,
        size=execution.artifact_size,
        overwrite=True,  # overwrite if we run the CLI command directly
    )

    if verbose:
        print(f"\nSuccessfully downloaded to {filepath}")

    if not extract:
        return str(filepath)

    if verbose:
        print(f"Extracting to: {extract_path}...")

    # extracting next to the target and renaming it keeps the old folder until the new one is complete
    staging_path = os.path.join(os.path.dirname(extract_path), f".{os.path.basename(extract_path)}.{uuid4().hex[:8]}.part")
    os.mkdir(staging_path)
    try:
        with tarfile.open(filepath, "r:gz") as tar:
            if hasattr(tarfile, "data_filter"):
                tar.extractall(path=staging_path, filter="data")
            else:
                tar.extractall(path=staging_path)
        if overwrite and os.path.lexists(extract_path):
            _remove_path(extract_path)
        os.rename(staging_path, extract_path)
    except tarfile.TarError as e:
        raise ValueError(f"Failed to extract archive: {e}") from e
    finally:
        if os.path.exists(staging_path):
            shutil.rmtree(staging_path)

    if verbose:
        print("Successfully extracted.")

    return extract_path


def download(
    *,
    client: AuthenticatedClient,
    query: FileQuery,
    base_dir: Path,
    allow_corrupt_files: bool = False,
    nested: bool = False,
    overwrite: bool = False,
    mcap_slice: Optional[kleinkram.api.file_transfer.McapSlice] = None,
    attachments: bool = False,
    attachments_only: bool = False,
    concurrency: int = kleinkram.api.file_transfer.DOWNLOAD_CONNECTIONS,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
) -> kleinkram.api.file_transfer.DownloadResult:
    """\
    downloads files, asserts that the destination dir exists
    returns a DownloadResult with counts and metrics

    if `mcap_slice` is given, `.mcap` files are fetched partially, using their
    index to transfer only the chunks holding the selected messages; files of
    any other type are skipped

    `attachments` also saves the attachments embedded in each `.mcap` into a
    folder `<name>_attachments` next to it; `attachments_only` saves only
    those folders and not the files themselves
    """
    if attachments_only and mcap_slice:
        raise ValueError("attachments_only downloads no messages, so it cannot be combined with a slice")

    if not base_dir.exists():
        raise ValueError(f"Destination {base_dir.absolute()} does not exist")
    if not base_dir.is_dir():
        raise ValueError(f"Destination {base_dir.absolute()} is not a directory")

    # retrieve files and get the destination paths
    try:
        files = list(kleinkram.api.routes.get_files(client, file_query=query))
    except httpx.HTTPStatusError:
        raise InvalidFileQuery(
            f"Could not look up {describe_file_query(query)}. Maybe you forgot to specify mission or project flags."
        )
    paths = file_paths_from_files(files, dest=base_dir, allow_nested=nested)

    if attachments_only:
        result = kleinkram.api.file_transfer.DownloadResult()
    else:
        result = kleinkram.api.file_transfer.download_files(
            client,
            paths,
            allow_corrupt_files=allow_corrupt_files,
            overwrite=overwrite,
            create_parents=nested,
            mcap_slice=mcap_slice,
            concurrency=concurrency,
            on_overall_progress_cb=on_overall_progress_cb,
            on_file_start_cb=on_file_start_cb,
            on_file_progress_cb=on_file_progress_cb,
            on_message_cb=on_message_cb,
        )

    if attachments or attachments_only:
        started = time.monotonic()
        try:
            for path, file in paths.items():
                kleinkram.api.file_transfer.download_mcap_attachments(
                    client,
                    file=file,
                    folder=kleinkram.api.file_transfer.attachments_folder(path),
                    result=result,
                    overwrite=overwrite,
                    allow_corrupt_files=allow_corrupt_files,
                    on_message_cb=on_message_cb,
                )
        except KeyboardInterrupt:
            result.elapsed_seconds += time.monotonic() - started
            raise transfer_interrupted(result)
        result.elapsed_seconds += time.monotonic() - started

    return result


def inspect_file(
    *,
    client: AuthenticatedClient,
    file: kleinkram.models.File,
    metadata: bool = False,
) -> kleinkram.api.mcap_summary.McapInfo:
    """\
    reads the header and summary section of a remote `.mcap` through range
    requests: topics, message counts, time range, schemas, attachments and how
    the chunks are stored; the messages themselves are not transferred

    `metadata` also reads the metadata records, one request each
    """
    return kleinkram.api.file_transfer.read_mcap_info(client, file=file, metadata=metadata)


def upload(
    *,
    client: AuthenticatedClient,
    query: MissionQuery,
    file_paths: Sequence[Path],
    create: bool = False,
    fix_filenames: bool = False,
    metadata: Optional[Dict[str, str]] = None,
    ignore_missing_metadata: bool = False,
    new_version: bool = False,
    workers: int = kleinkram.api.file_transfer.UPLOAD_WORKERS,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
) -> kleinkram.api.file_transfer.UploadResult:
    """\
    uploads files to a mission

    create a mission if it does not exist if `create` is True
    in that case you can also specify `metadata` and `ignore_missing_metadata`

    if `fix_filenames` is True, badly named files are accepted and uploaded
    under a sanitized name instead of raising, see `get_filename`

    set `new_version` to upload files that already exist with other content as
    a new version instead of skipping them

    `workers` is how many files are uploaded at once
    """
    if workers < 1:
        raise ValueError("workers must be at least 1")
    # check that file paths are for valid files and have valid suffixes
    check_file_paths(file_paths, check_filename=not fix_filenames)
    # fail on clashing upload names before touching the server
    filename_map = get_filename_map(file_paths)

    try:
        mission = kleinkram.api.routes.get_mission(client, query=query)
    except MissionNotFound:
        if not create:
            raise
        mission = None

    if create and mission is None:
        # check if project exists and get its id at the same time
        project = kleinkram.api.routes.get_project(client, query=query.project_query, exact_match=True)
        project_id = project.id
        project_required_metadata_types = project.required_metadata_types
        mission_name = check_mission_query_is_creatable(query)
        create_mission(
            client,
            project_id,
            mission_name,
            metadata=metadata or {},
            ignore_missing_metadata=ignore_missing_metadata,
            required_metadata_types=project_required_metadata_types,
        )
        mission = kleinkram.api.routes.get_mission(client, query)

    assert mission is not None, "unreachable"

    new_versions: List[str] = []
    if new_version:
        file_query = FileQuery(mission_query=MissionQuery(ids=[mission.id]))
        remote_files = {f.name: f for f in kleinkram.api.routes.get_files(client, file_query=file_query)}
        new_versions = [
            name
            for name, path in filename_map.items()
            if _planned_action(path, remote_files.get(name), new_version=True) == UploadAction.NEW_VERSION
        ]

    result = kleinkram.api.file_transfer.upload_files(
        client,
        filename_map,
        mission.id,
        n_workers=workers,
        new_versions=new_versions,
        on_overall_progress_cb=on_overall_progress_cb,
        on_file_start_cb=on_file_start_cb,
        on_file_progress_cb=on_file_progress_cb,
        on_message_cb=on_message_cb,
    )
    try:
        _check_existing_files(
            client, mission_id=mission.id, filename_map=filename_map, result=result, on_message_cb=on_message_cb
        )
    except KeyboardInterrupt:
        # the uploads are done: keep their result, like a Ctrl+C during the transfer
        raise transfer_interrupted(result) from None
    return result


def _check_existing_files(
    client: AuthenticatedClient,
    *,
    mission_id: UUID,
    filename_map: Mapping[str, Path],
    result: kleinkram.api.file_transfer.UploadResult,
    on_message_cb: Optional[OnMessageCb] = None,
) -> None:
    """\
    the server refuses a file whose name is taken in the mission without
    looking at the content; compare the refused files with the files in the
    mission and record the ones that differ in `result.conflicts`, so a
    changed local file is not reported as "already uploaded"
    """
    if not result.existing:
        return

    names = {path: name for name, path in filename_map.items()}
    file_query = FileQuery(mission_query=MissionQuery(ids=[mission_id]))
    try:
        remote_files = {f.name: f for f in kleinkram.api.routes.get_files(client, file_query=file_query)}
    except Exception as e:  # the uploads are done, never lose their result over this check
        # report them as not compared, also when nobody listens to messages
        result.unchecked.extend(result.existing)
        if on_message_cb is not None:
            on_message_cb(f"could not compare skipped files with the mission: {e}", True)
        return

    for path in result.existing:
        try:
            action = _planned_action(path, remote_files.get(names[path]))
        except OSError as e:  # e.g. the local file vanished or became unreadable while hashing
            result.unchecked.append(path)
            if on_message_cb is not None:
                on_message_cb(f"could not compare {path} with the mission: {e}", True)
            continue

        if action == UploadAction.SKIP_DIFFERENT:
            result.conflicts.append(path)
            if on_message_cb is not None:
                on_message_cb(f"NOT uploaded {path}: a different file named {names[path]} is in the mission", True)
        elif action in (UploadAction.SKIP_UNCHECKED, UploadAction.UPLOAD):
            # UPLOAD: the file that blocked the name is gone (deleted or its
            # upload canceled) since the server refused ours; nothing uploads
            # it now, so it is not in the mission and must not pass silently
            result.unchecked.append(path)


def _check_required_metadata(required_metadata_types: Optional[List[str]], metadata: Mapping[str, Any]) -> None:
    if not required_metadata_types:
        return
    supplied = {name.lower() for name in metadata}
    missing = [name for name in required_metadata_types if name.lower() not in supplied]
    if missing:
        raise kleinkram.errors.InvalidMissionMetadata(f"Missing required mission metadata: {', '.join(missing)}")


def _planned_action(path: Path, remote_file: Optional[kleinkram.models.File], *, new_version: bool = False) -> UploadAction:
    """\
    mirrors the server: a name that exists in the mission (unless the earlier
    upload was canceled) is refused without looking at the content; the
    content is compared only to tell the user whether that is fine

    with `new_version`, a file whose content differs (or is broken on the
    server) is uploaded as a new version
    """
    if remote_file is None or remote_file.state == FileState.CANCELED:
        return UploadAction.UPLOAD
    if remote_file.state != FileState.OK or not remote_file.hash:
        busy = remote_file.state in (FileState.UPLOADING, FileState.CONVERTING, FileState.OK)
        return UploadAction.NEW_VERSION if new_version and not busy else UploadAction.SKIP_UNCHECKED
    different = UploadAction.NEW_VERSION if new_version else UploadAction.SKIP_DIFFERENT
    if remote_file.size != path.stat().st_size:
        return different
    if remote_file.hash != b64_md5(path):
        return different
    return UploadAction.SKIP_SAME


def plan_upload(
    *,
    client: AuthenticatedClient,
    query: MissionQuery,
    file_paths: Sequence[Path],
    create: bool = False,
    fix_filenames: bool = False,
    metadata: Optional[Dict[str, str]] = None,
    ignore_missing_metadata: bool = False,
    new_version: bool = False,
) -> UploadPlan:
    """\
    what `upload` with the same arguments would do, without changing anything

    runs the same local checks and raises the same errors as `upload` (bad
    files, clashing names, missing mission without `create`, invalid
    mission name or metadata), but only reads from the server
    """
    check_file_paths(file_paths, check_filename=not fix_filenames)
    filename_map = get_filename_map(file_paths)

    try:
        mission = kleinkram.api.routes.get_mission(client, query=query)
    except MissionNotFound:
        if not create:
            raise
        project = kleinkram.api.routes.get_project(client, query=query.project_query, exact_match=True)
        mission_name = check_mission_query_is_creatable(query)
        _validate_mission_name(client, project.id, mission_name)
        if not ignore_missing_metadata:
            _check_required_metadata(project.required_metadata_types, metadata or {})
        _get_metadata_map(client, project.id, metadata or {})
        return UploadPlan(
            project_name=project.name,
            mission_name=mission_name,
            mission_id=None,
            files=[
                PlannedUpload(path=path, name=name, size=path.stat().st_size, action=UploadAction.UPLOAD)
                for name, path in filename_map.items()
            ],
        )

    file_query = FileQuery(mission_query=MissionQuery(ids=[mission.id]))
    remote_files = {f.name: f for f in kleinkram.api.routes.get_files(client, file_query=file_query)}

    planned = []
    for name, path in filename_map.items():
        remote_file = remote_files.get(name)
        planned.append(
            PlannedUpload(
                path=path,
                name=name,
                size=path.stat().st_size,
                action=_planned_action(path, remote_file, new_version=new_version),
                remote_state=remote_file.state if remote_file is not None else None,
            )
        )

    return UploadPlan(
        project_name=mission.project_name,
        mission_name=mission.name,
        mission_id=mission.id,
        files=planned,
    )


def verify(
    *,
    client: AuthenticatedClient,
    query: MissionQuery,
    file_paths: Sequence[Path],
    skip_hash: Optional[bool] = None,
    check_file_hash: bool = True,
    check_file_size: bool = False,
    verbose: bool = False,
) -> Dict[Path, FileVerificationStatus]:

    if skip_hash is not None:
        warnings.warn(
            "verify(..., skip_hash=...) is deprecated and will be removed in kleinkram 1.0.0, use check_file_hash instead.",
            DeprecationWarning,
            stacklevel=3,  # the caller of `kleinkram.verify`
        )
        check_file_hash = not skip_hash

    # check that file paths are for valid files and have valid suffixes; the
    # naming rule for new files is not checked, verify only looks files up
    check_file_paths(file_paths, check_filename=False)
    # raises on name clashes before any request is made
    get_filename_map(file_paths)

    # check that the mission exists
    _ = kleinkram.api.routes.get_mission(client, query)

    remote_files = {f.name: f for f in kleinkram.api.routes.get_files(client, file_query=FileQuery(mission_query=query))}
    filename_map = get_verify_filename_map(file_paths, remote_files)

    # verify files
    file_status: Dict[Path, FileVerificationStatus] = {}
    for name, file in tqdm(
        filename_map.items(),
        desc="verifying files",
        unit="file",
        disable=not verbose,
    ):
        if name not in remote_files:
            file_status[file] = FileVerificationStatus.MISSING
            continue

        remote_file = remote_files[name]

        if remote_file.state == FileState.UPLOADING:
            file_status[file] = FileVerificationStatus.UPLOADING
        elif remote_file.state == FileState.OK:

            # default case, will be overwritten if we find a mismatch
            file_status[file] = FileVerificationStatus.UPLOADED

            if check_file_size:
                if remote_file.size == file.stat().st_size:
                    file_status[file] = FileVerificationStatus.UPLOADED
                else:
                    file_status[file] = FileVerificationStatus.MISMATCHED_SIZE

            if file_status[file] != FileVerificationStatus.UPLOADED:
                continue  # abort if we already found a mismatch

            if check_file_hash:
                if remote_file.hash is None:
                    file_status[file] = FileVerificationStatus.COMPUTING_HASH
                elif remote_file.hash == b64_md5(file):
                    file_status[file] = FileVerificationStatus.UPLOADED
                else:
                    file_status[file] = FileVerificationStatus.MISMATCHED_HASH

        else:
            file_status[file] = FileVerificationStatus.UNKNOWN

    return file_status


def list_templates(client: AuthenticatedClient, *, latest_only: bool = True) -> List[kleinkram.models.ActionTemplate]:
    templates = kleinkram.api.routes.get_templates(client)

    if not latest_only:
        return list(templates)

    # templates are ordered from newest to oldest
    seen_names = set()
    latest_templates = []
    for template in templates:
        if template.name not in seen_names:
            seen_names.add(template.name)
            latest_templates.append(template)

    return latest_templates


def update_file(
    *,
    client: AuthenticatedClient,
    file_id: UUID,
    new_name: Optional[str] = None,
    date: Optional[datetime] = None,
) -> None:
    """\
    rename a file or change its recording date

    fields that are not passed keep their current value. A new name has to keep
    the file's extension (e.g. a `.bag` stays a `.bag`); the API rejects it
    otherwise. To move files to another mission, use `move_files`.
    """
    if new_name is None and date is None:
        raise ValueError("at least one of new_name or date must be provided")

    # the endpoint expects the full name and date, fill in what the caller left out
    try:
        file = kleinkram.api.routes.get_file_by_id(client, file_id)
    except httpx.HTTPStatusError as e:
        if e.response.status_code == 403:
            raise kleinkram.errors.AccessDenied(f"cannot read file: {file_id}") from e
        raise
    kleinkram.api.routes._update_file(
        client,
        file_id,
        filename=new_name if new_name is not None else file.name,
        date=date if date is not None else file.date,
    )


def _metadata_value_to_payload(value: MetadataValue) -> MetadataPayloadValue:
    """\
    render a value that was read back from the API into request payload form

    numbers and booleans are sent as native JSON values: the API parses number
    *strings* with `parseInt`, which would truncate a decimal that the caller
    never even touched
    """
    if value.type_ == MetadataValueType.NUMBER:
        return float(value.value)
    if value.type_ == MetadataValueType.BOOLEAN:
        return value.value.strip().lower() == "true"
    return value.value


def _merge_mission_metadata(
    client: AuthenticatedClient, mission_id: UUID, metadata: Mapping[str, str]
) -> Dict[UUID, MetadataPayloadValue]:
    """\
    merge `metadata` over the metadata the mission currently has

    the result is keyed by metadata *type* uuid: entries the caller did not
    touch keep the uuid the API reported for them
    """
    mission = kleinkram.api.routes.get_mission(client, MissionQuery(ids=[mission_id]))

    # names are only resolved for the entries the caller actually supplied
    merged: Dict[UUID, MetadataPayloadValue] = dict(_get_metadata_map(client, mission.project_id, metadata))

    for name, value in mission.metadata.items():
        type_id = value.type_id
        if type_id is None:
            raise kleinkram.errors.InvalidMissionMetadata(
                f"cannot resolve the metadata type of the mission's existing field: {name}"
            )

        if type_id in merged:
            continue  # overridden by the caller
        merged[type_id] = _metadata_value_to_payload(value)

    return merged


def update_mission(*, client: AuthenticatedClient, mission_id: UUID, metadata: Dict[str, str]) -> None:
    """\
    update a mission's metadata

    `metadata` is merged over the mission's existing metadata: fields that are
    not mentioned keep their current value. The endpoint behind this replaces
    the mission's full metadata set, so sending a partial `metadata` straight
    through would delete everything it does not mention — including metadata
    the project requires.
    """
    merged = _merge_mission_metadata(client, mission_id, metadata)
    kleinkram.api.routes._update_mission(client, mission_id, metadata=merged)


def update_project(
    *,
    client: AuthenticatedClient,
    project_id: UUID,
    description: Optional[str] = None,
    new_name: Optional[str] = None,
) -> None:
    if new_name is not None:
        error = get_name_validation_error(new_name, "Project name")
        if error:
            raise kleinkram.errors.ProjectValidationError(error)

    # TODO: this function should do more in the future
    kleinkram.api.routes._update_project(client, project_id, description=description, new_name=new_name)


def update_trigger(
    client: AuthenticatedClient,
    trigger_uuid: UUID,
    *,
    trigger_name: Optional[str] = None,
    description: Optional[str] = None,
    template_uuid: Optional[UUID] = None,
    mission_uuid: Optional[UUID] = None,
    type_: Optional[TriggerType] = None,
    config: Optional[TriggerConfig] = None,
) -> None:

    if not is_valid_uuid4(str(trigger_uuid)):
        raise kleinkram.errors.TriggerValidationError("Invalid trigger UUID")

    trigger = kleinkram.api.routes.get_trigger(client, trigger_uuid)

    if mission_uuid is not None:
        try:
            mission = kleinkram.api.routes.get_mission(client, MissionQuery(ids=[mission_uuid]))
            mission_uuid = mission.id
        except kleinkram.errors.MissionNotFound as e:
            raise kleinkram.errors.TriggerValidationError(str(e)) from e
        except kleinkram.errors.InvalidMissionQuery as e:
            raise kleinkram.errors.TriggerValidationError(f"Invalid mission query: {e}") from e
        except Exception as e:
            raise kleinkram.errors.TriggerValidationError(f"Unexpected error occurred: {e}") from e

    if mission_uuid is None:
        mission_uuid = trigger.mission_uuid

    # like the server: an unchanged name is kept even if it predates the naming rules,
    # but it must still be unique in the mission the trigger ends up in
    new_name = trigger.name if trigger_name is None else trigger_name
    if new_name != trigger.name:
        _validate_trigger_name(client, new_name, mission_uuid, trigger_uuid)
    elif mission_uuid != trigger.mission_uuid:
        _raise_if_trigger_name_taken(client, new_name, mission_uuid, trigger_uuid)

    if template_uuid is not None:
        try:
            _validate_template_existence(client, template_uuid)
        except kleinkram.errors.TemplateNotFound as e:
            raise kleinkram.errors.TriggerValidationError(str(e)) from e
        except Exception as e:
            raise kleinkram.errors.TriggerValidationError(f"Unexpected error occurred: {e}") from e

    if (type_ is not None and config is None) or (config is not None and type_ is None):
        raise kleinkram.errors.TriggerValidationError("If type or config is provided, both must be provided")

    if type_ is not None:
        assert config is not None
        _validate_trigger_type_and_config(type_, config)

    kleinkram.api.routes._update_trigger(
        client,
        trigger_uuid,
        name=trigger_name,
        description=description,
        template_uuid=template_uuid,
        mission_uuid=mission_uuid,
        type_=type_,
        config=config,
    )


def delete_files(*, client: AuthenticatedClient, file_ids: Collection[UUID]) -> None:
    """\
    deletes multiple files accross multiple missions
    """
    if not file_ids:
        return

    # we need to check that file_ids is not empty, otherwise this is bad
    files = list(kleinkram.api.routes.get_files(client, FileQuery(ids=list(file_ids))))

    # check if all file_ids were actually found
    found_ids = [f.id for f in files]
    for file_id in file_ids:
        if file_id not in found_ids:
            raise kleinkram.errors.FileNotFound(name=f"with id {file_id}", advice="No files were deleted.")

    # to prevent catastrophic mistakes from happening *again*
    assert set(file_ids) == set([file.id for file in files]), "unreachable"

    # we can only batch delete files within the same mission
    missions_to_files: Dict[UUID, List[UUID]] = {}
    for file in files:
        if file.mission_id not in missions_to_files:
            missions_to_files[file.mission_id] = []
        missions_to_files[file.mission_id].append(file.id)

    for mission_id, ids_ in missions_to_files.items():
        kleinkram.api.routes._delete_files(client, file_ids=ids_, mission_id=mission_id)


def move_files(
    *,
    client: AuthenticatedClient,
    file_ids: Collection[UUID],
    mission_id: UUID,
    renames: Optional[Mapping[UUID, str]] = None,
) -> None:
    """\
    moves files into another mission, which may belong to another project

    `renames` gives files a new name in the target mission. the move is
    all-or-nothing: on a name conflict the API refuses it and no file moves
    """
    if not file_ids:
        return
    kleinkram.api.routes._move_files(client, list(file_ids), mission_id, renames or {})


def copy_files(
    *,
    client: AuthenticatedClient,
    file_ids: Collection[UUID],
    mission_id: UUID,
    renames: Optional[Mapping[UUID, str]] = None,
    wait: bool = True,
) -> List[UUID]:
    """\
    copies files into another mission, the originals stay where they are

    the server copies the data in the background. returns the ids of the
    copies in the order of `file_ids`, with `wait` once all are finished
    """
    if not file_ids:
        return []
    copies = kleinkram.api.routes._copy_files(client, list(file_ids), mission_id, renames or {})
    if wait:
        wait_for_copies(client=client, file_ids=copies)
    return copies


def wait_for_copies(*, client: AuthenticatedClient, file_ids: Sequence[UUID]) -> None:
    """\
    waits until the copies made by `copy_files` are finished

    raises `FileCopyError` if some failed and `FileCopyStatusUnknown` if the
    server cannot be asked. Ctrl+C only stops the waiting
    """
    try:
        failed = _poll_copies(client, file_ids)
    except KeyboardInterrupt:
        raise kleinkram.errors.copy_interrupted(file_ids) from None
    except Exception as e:
        raise kleinkram.errors.FileCopyStatusUnknown(file_ids) from e
    if failed:
        raise kleinkram.errors.FileCopyError(file_ids, failed)


def _poll_copies(client: AuthenticatedClient, file_ids: Sequence[UUID]) -> Dict[UUID, str]:
    """returns the reasons of the copies that failed once none is pending"""
    pending = list(file_ids)
    failed: Dict[UUID, str] = {}
    delay = COPY_POLL_MIN_SECONDS
    errors = 0

    while True:
        try:
            found = {file.id: file for file in _get_copies(client, pending)}
            errors = 0
        except (httpx.TransportError, httpx.HTTPStatusError) as e:
            # the server can be briefly away, e.g. for an update
            if isinstance(e, httpx.HTTPStatusError) and e.response.status_code < 500:
                raise
            errors += 1
            if errors >= COPY_POLL_MAX_ERRORS:
                raise
            logger.warning("could not check the copies, trying again: %s", e)
        else:
            for file_id in pending:
                file = found.get(file_id)
                if file is None:
                    failed[file_id] = "the copy was deleted or is not accessible"
                elif file.state not in (FileState.UPLOADING, FileState.OK):
                    failed[file_id] = f"{file.name}: {file.state_comment or file.state.value}"
            pending = [file_id for file_id in pending if file_id in found and found[file_id].state == FileState.UPLOADING]
            if not pending:
                return failed

        time.sleep(delay)
        delay = min(delay * 2, COPY_POLL_MAX_SECONDS)


def _get_copies(client: AuthenticatedClient, file_ids: Sequence[UUID]) -> Iterator[File]:
    # the ids are part of the URL, whose length is limited
    for start in range(0, len(file_ids), COPY_POLL_BATCH_SIZE):
        end = start + COPY_POLL_BATCH_SIZE
        yield from kleinkram.api.routes.get_files(client, FileQuery(ids=list(file_ids[start:end])))


def delete_mission(*, client: AuthenticatedClient, mission_id: UUID) -> None:
    mquery = MissionQuery(ids=[mission_id])
    mission = kleinkram.api.routes.get_mission(client, mquery)
    files = list(kleinkram.api.routes.get_files(client, file_query=FileQuery(mission_query=mquery)))

    # delete the files and then the mission
    kleinkram.api.routes._delete_files(client, [f.id for f in files], mission.id)
    kleinkram.api.routes._delete_mission(client, mission_id)


def delete_project(*, client: AuthenticatedClient, project_id: UUID) -> None:
    pquery = ProjectQuery(ids=[project_id])
    _ = kleinkram.api.routes.get_project(client, pquery, exact_match=True)  # check if project exists

    # delete all missions and files
    missions = list(kleinkram.api.routes.get_missions(client, mission_query=MissionQuery(project_query=pquery)))
    for mission in missions:
        delete_mission(client=client, mission_id=mission.id)

    # delete the project
    kleinkram.api.routes._delete_project(client, project_id)


def update_project_readme(*, client: AuthenticatedClient, project_id: UUID, content: str) -> None:
    if not content.strip():
        raise kleinkram.errors.ProjectValidationError("The README is empty, delete it instead")
    if len(content) > PROJECT_README_MAX_LENGTH:
        raise kleinkram.errors.ProjectValidationError(
            f"The README has {len(content)} characters, at most {PROJECT_README_MAX_LENGTH} are allowed"
        )
    kleinkram.api.routes._update_project_readme(client, project_id, content=content)


def delete_template(*, client: AuthenticatedClient, template_id: UUID) -> bool:
    """
    deletes a template, returns True if the template was archived due to existing
    executions, False otherwise. Furthermore, it is only possible to delete the
    latest revision of a template, otherwise a TemplateDeletionError is raised.
    Deletion of a template also deletes/archives all revisions.

    TODO: Think about adding a force flag to first delete all executions of a template and then delete the template.
    """

    revisions = list(kleinkram.api.routes.get_template_revisions(client, template_id))

    if len(revisions) == 0:
        raise TemplateNotFound(name=f"with id {template_id}")

    if template_id != revisions[0].uuid:
        raise kleinkram.errors.TemplateDeletionError("Only the latest revision of a template can be deleted")

    # the backend knows whether it was archived or deleted. However, as of now, it does
    # not return it via the API. Therefore, we need to check manually if there are any
    # executions for this template to determine if it was archived or deleted.
    # Ideally, we should modify the backend to return this information in the
    # response of the delete request, so we don't have to do an extra API call here.
    archived = False
    execution_query = ExecutionQuery(template_name=revisions[0].name)
    executions = list(kleinkram.api.routes.get_executions(client, query=execution_query))
    for execution in executions:
        for revision in revisions:
            if execution.template_id == revision.uuid:
                archived = True

    kleinkram.api.routes._delete_template(client, template_id=template_id)
    return archived


def delete_execution(*, client: AuthenticatedClient, execution_id: UUID) -> None:
    if not is_valid_uuid4(str(execution_id)):
        raise kleinkram.errors.ExecutionValidationError("Invalid UUID")
    kleinkram.api.routes._delete_execution(client, execution_id)


def report_diagnostic(
    *,
    client: AuthenticatedClient,
    execution_id: UUID,
    severity: str,
    message: str,
    code: Optional[str] = None,
    file: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
) -> None:
    if not is_valid_uuid4(str(execution_id)):
        raise kleinkram.errors.ExecutionValidationError("Invalid UUID")
    kleinkram.api.routes._report_diagnostic(
        client,
        execution_id,
        severity=severity,
        message=message,
        code=code,
        file=file,
        details=details,
    )


def get_diagnostics(*, client: AuthenticatedClient, execution_id: UUID) -> Tuple[List[Diagnostic], bool]:
    if not is_valid_uuid4(str(execution_id)):
        raise kleinkram.errors.ExecutionValidationError("Invalid UUID")
    return kleinkram.api.routes._get_diagnostics(client, execution_id)


def cancel_execution(*, client: AuthenticatedClient, execution_id: UUID) -> None:
    if not is_valid_uuid4(str(execution_id)):
        raise kleinkram.errors.ExecutionValidationError("Invalid UUID")
    kleinkram.api.routes._cancel_execution(client, execution_id)


def delete_trigger(*, client: AuthenticatedClient, trigger_uuid: UUID) -> None:
    if not is_valid_uuid4(str(trigger_uuid)):
        raise kleinkram.errors.TriggerValidationError("Invalid UUID")
    kleinkram.api.routes._delete_trigger(client, trigger_uuid)


def resolve_template(client: AuthenticatedClient, template: Union[str, UUID]) -> UUID:
    """\
    resolve a template given by UUID or by name (latest version) to its UUID
    """
    template_str = str(template)
    if is_valid_uuid4(template_str):
        template_uuid = UUID(template_str)
        _ = kleinkram.api.routes.get_template(client, template_uuid)  # check if template exists
        return template_uuid

    names = []
    for template_ in kleinkram.api.routes.get_templates(client):
        if template_.name == template_str:
            return template_.uuid
        names.append(template_.name)
    raise TemplateNotFound(name=f"'{template_str}'", suggestions=close_matches(template_str, names))


def launch_execution(
    client: AuthenticatedClient,
    mission_query: MissionQuery,
    template: Union[str, UUID],
) -> UUID:
    """
    business logic to resolve a mission and template, and launch an execution.
    """
    # 1. Resolve Mission
    mission_obj = kleinkram.api.routes.get_mission(client, mission_query)
    mission_uuid = mission_obj.id

    # 2. Resolve Template to UUID
    template_uuid = resolve_template(client, template)

    # 3. Launch Execution via API Route
    execution_id = kleinkram.api.routes._launch_execution(client, mission_uuid, template_uuid)
    return execution_id


MAX_SCRIPT_BYTES = 1024 * 1024


def run_script(
    client: AuthenticatedClient,
    mission_query: MissionQuery,
    script_path: Path,
    *,
    max_runtime_hours: Optional[float] = None,
) -> UUID:
    """
    business logic to resolve a mission and submit a single Python file as an action.
    """
    script = _read_script(script_path)

    mission_obj = kleinkram.api.routes.get_mission(client, mission_query)

    return kleinkram.api.routes._submit_script_action(
        client,
        mission_obj.id,
        script=script,
        filename=script_path.name,
        max_runtime_hours=max_runtime_hours,
    )


def _read_script(script_path: Path) -> str:
    """
    Reads a script and rejects what the API would reject anyway, so that an
    obvious mistake fails locally instead of after a round trip.
    """
    if script_path.suffix != ".py":
        raise kleinkram.errors.ExecutionValidationError(f"`{script_path}` is not a Python file (expected a `.py` suffix).")

    if not SCRIPT_FILENAME_PATTERN.fullmatch(script_path.name):
        raise kleinkram.errors.ExecutionValidationError(
            f"`{script_path.name}` is not a usable script name; use letters, digits, `.`, `-` and `_` only."
        )

    raw = script_path.read_bytes()
    if not raw:
        raise kleinkram.errors.ExecutionValidationError(f"`{script_path}` is empty.")

    if len(raw) > MAX_SCRIPT_BYTES:
        raise kleinkram.errors.ExecutionValidationError(
            f"`{script_path}` is {len(raw)} bytes, the limit is {MAX_SCRIPT_BYTES} bytes. "
            "Build a Docker action for anything larger."
        )

    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as e:
        raise kleinkram.errors.ExecutionValidationError(f"`{script_path}` is not valid UTF-8 text.") from e


def _warn_deprecated_kwarg(old: str, new: str) -> None:
    warnings.warn(
        f"create_mission(..., {old}=...) is deprecated and will be removed in kleinkram 1.0.0, use {new} instead.",
        DeprecationWarning,
        stacklevel=3,
    )


def create_mission(
    client: AuthenticatedClient,
    project_id: UUID,
    mission_name: str,
    *,
    metadata: Optional[Dict[str, str]] = None,
    ignore_missing_metadata: bool = False,
    required_metadata_types: Optional[List[str]] = None,
    ignore_missing_tags: Optional[bool] = None,
    required_tags: Optional[List[str]] = None,
) -> UUID:
    """\
    `ignore_missing_tags` and `required_tags` are deprecated aliases of
    `ignore_missing_metadata` and `required_metadata_types`, removed in 1.0.0
    """
    if ignore_missing_tags is not None:
        _warn_deprecated_kwarg("ignore_missing_tags", "ignore_missing_metadata")
        ignore_missing_metadata = ignore_missing_tags
    if required_tags is not None:
        _warn_deprecated_kwarg("required_tags", "required_metadata_types")
        if required_metadata_types is None:
            required_metadata_types = required_tags

    if metadata is None:
        metadata = {}

    _validate_mission_name(client, project_id, mission_name)
    if not ignore_missing_metadata:
        _check_required_metadata(required_metadata_types, metadata)

    metadata_map = _get_metadata_map(client, project_id, metadata)
    mission_id = kleinkram.api.routes._create_mission(
        client,
        project_id,
        mission_name,
        metadata=metadata_map,
        ignore_missing_metadata=ignore_missing_metadata,
    )
    _validate_mission_created(client, str(project_id), mission_name)
    return mission_id


def create_project(client: AuthenticatedClient, project_name: str, description: str) -> UUID:
    _validate_project_name(client, project_name, description)
    return kleinkram.api.routes._create_project(client, project_name, description)


def create_template(
    client: AuthenticatedClient,
    name: str,
    description: str,
    docker_image: str,
    cpu_cores: int,
    cpu_memory_gb: int,
    gpu_memory_gb: int,
    max_runtime_minutes: int,
    access_rights: int = 0,
    command: Optional[str] = None,
    entrypoint: Optional[str] = None,
    owner: Optional[kleinkram.models.TemplateOwner] = None,
    visibility: Optional[str] = None,
) -> UUID:
    """
    Without `owner` the template is personal; without `visibility` only its
    owner sees it.
    """
    _validate_template_name(client, name, description)
    _validate_docker_namespace(docker_image)
    _validate_docker_image(docker_image)
    _validate_access_rights(access_rights)
    _validate_resource_limits(
        cpu_cores=cpu_cores,
        cpu_memory_gb=cpu_memory_gb,
        gpu_memory_gb=gpu_memory_gb,
        max_runtime_minutes=max_runtime_minutes,
    )
    return kleinkram.api.routes._create_template(
        client,
        name,
        description,
        docker_image,
        cpu_cores,
        cpu_memory_gb,
        gpu_memory_gb,
        max_runtime_minutes,
        access_rights,
        command,
        entrypoint,
        owner=owner,
        visibility=_template_visibility(visibility) if visibility is not None else None,
    )


TEMPLATE_VISIBILITIES = ("owner", "everyone")


def _template_visibility(visibility: str) -> str:
    if visibility.lower() not in TEMPLATE_VISIBILITIES:
        raise kleinkram.errors.TemplateValidationError(
            f"Visibility must be one of {', '.join(TEMPLATE_VISIBILITIES)}, got '{visibility}'"
        )
    return visibility.upper()


def resolve_template_owner(
    client: AuthenticatedClient,
    *,
    project: Optional[str] = None,
    group: Optional[str] = None,
) -> kleinkram.models.TemplateOwner:
    """
    Resolve a project or an access group, by id or name, to an owner the
    logged-in user may give a template. With neither, the owner is the user
    themself (their personal group).
    """
    if project is not None and group is not None:
        raise kleinkram.errors.TemplateValidationError("Give either a project or a group as owner, not both")

    options = kleinkram.api.routes.get_template_owner_options(client)
    if project is None and group is None:
        for option in options:
            if option.personal:
                return option
        raise kleinkram.errors.TemplateValidationError("Your account has no personal group to own templates")

    kind, wanted = ("PROJECT", project) if project is not None else ("GROUP", group)
    candidates = [option for option in options if option.kind == kind and not option.personal]
    for option in candidates:
        if str(option.uuid) == wanted or option.name == wanted:
            return option

    noun = "project" if kind == "PROJECT" else "group"
    needed = "Write access to" if kind == "PROJECT" else "membership of"
    names = [option.name for option in candidates]
    suggestions = close_matches(str(wanted), names)
    hint = f" Did you mean: {', '.join(suggestions)}?" if suggestions else ""
    raise kleinkram.errors.TemplateValidationError(
        f"No {noun} '{wanted}' you can give templates to; owning a template needs {needed} the {noun}.{hint}"
    )


def change_template_owner(
    client: AuthenticatedClient,
    template_id: UUID,
    owner: kleinkram.models.TemplateOwner,
) -> None:
    """Move every version of the template to `owner`."""
    kleinkram.api.routes._change_template_owner(client, template_id, owner)


def change_template_visibility(client: AuthenticatedClient, template_id: UUID, visibility: str) -> None:
    """Set who sees and runs every version of the template: "owner" or "everyone"."""
    kleinkram.api.routes._change_template_visibility(client, template_id, _template_visibility(visibility))


def create_template_version(
    client: AuthenticatedClient,
    template_id: UUID,
    *,
    description: Optional[str] = None,
    docker_image: Optional[str] = None,
    cpu_cores: Optional[int] = None,
    cpu_memory_gb: Optional[int] = None,
    gpu_memory_gb: Optional[int] = None,
    max_runtime_minutes: Optional[int] = None,
    access_rights: Optional[int] = None,
    command: Optional[str] = None,
    entrypoint: Optional[str] = None,
) -> UUID:
    current = kleinkram.api.routes.get_template(client, template_id)

    final_description = description if description is not None else current.description
    final_docker_image = docker_image if docker_image is not None else current.image_name
    final_access_rights = access_rights if access_rights is not None else current.access_rights

    if not final_description:
        raise kleinkram.errors.TemplateValidationError("Template description is required")
    if not final_docker_image:
        raise kleinkram.errors.TemplateValidationError("Docker image is required")

    _validate_docker_namespace(final_docker_image)
    _validate_docker_image(final_docker_image)
    _validate_access_rights(final_access_rights)

    final_cpu_cores = cpu_cores if cpu_cores is not None else current.cpu_cores
    final_cpu_memory_gb = cpu_memory_gb if cpu_memory_gb is not None else current.cpu_memory_gb
    final_gpu_memory_gb = gpu_memory_gb if gpu_memory_gb is not None else current.gpu_memory_gb
    final_max_runtime_minutes = max_runtime_minutes if max_runtime_minutes is not None else current.max_runtime_minutes

    _validate_resource_limits(
        cpu_cores=final_cpu_cores,
        cpu_memory_gb=final_cpu_memory_gb,
        gpu_memory_gb=final_gpu_memory_gb,
        max_runtime_minutes=final_max_runtime_minutes,
    )

    return kleinkram.api.routes._create_template_version(
        client,
        template_id,
        name=current.name,
        description=final_description,
        docker_image=final_docker_image,
        cpu_cores=final_cpu_cores,
        cpu_memory_gb=final_cpu_memory_gb,
        gpu_memory_gb=final_gpu_memory_gb,
        max_runtime_minutes=final_max_runtime_minutes,
        access_rights=final_access_rights,
        command=command if command is not None else current.command,
        entrypoint=entrypoint if entrypoint is not None else current.entrypoint,
    )


def create_trigger(
    client: AuthenticatedClient,
    trigger_name: str,
    description: str,
    template_uuid: UUID,
    mission_uuid: UUID,
    type_: TriggerType,
    config: TriggerConfig,
) -> UUID:

    try:
        mission = kleinkram.api.routes.get_mission(client, MissionQuery(ids=[mission_uuid]))
    except kleinkram.errors.MissionNotFound as e:
        raise kleinkram.errors.TriggerValidationError(str(e)) from e
    except kleinkram.errors.InvalidMissionQuery as e:
        raise kleinkram.errors.TriggerValidationError(f"Invalid mission query: {e}") from e
    except Exception as e:
        raise kleinkram.errors.TriggerValidationError(f"Unexpected error occurred: {e}") from e

    _validate_trigger_name(client, trigger_name, mission.id)

    if not is_valid_uuid4(str(template_uuid)):
        raise kleinkram.errors.TriggerValidationError("Invalid template UUID")
    try:
        _validate_template_existence(client, template_uuid)
    except kleinkram.errors.TemplateNotFound as e:
        raise kleinkram.errors.TriggerValidationError(str(e)) from e
    except Exception as e:
        raise kleinkram.errors.TriggerValidationError(f"Unexpected error occurred: {e}") from e

    _validate_trigger_type_and_config(type_, config)

    return kleinkram.api.routes._create_trigger(
        client,
        trigger_name,
        description,
        template_uuid,
        mission.id,
        type_,
        config,
    )


def _mission_name_is_available(client: AuthenticatedClient, mission_name: str, project_id: UUID) -> bool:
    mission_query = MissionQuery(patterns=[mission_name], project_query=ProjectQuery(ids=[project_id]))
    try:
        _ = kleinkram.api.routes.get_mission(client, mission_query)
    except MissionNotFound:
        return True
    return False


def _validate_mission_name(client: AuthenticatedClient, project_id: UUID, mission_name: str) -> None:
    error = get_name_validation_error(mission_name, "Mission name")
    if error:
        raise ValueError(error)

    if not _mission_name_is_available(client, mission_name, project_id):
        raise kleinkram.errors.MissionExists(f"Mission with name: `{mission_name}` already exists in project: {project_id}")


def _project_name_is_available(client: AuthenticatedClient, project_name: str) -> bool:
    project_query = ProjectQuery(patterns=[project_name])
    try:
        _ = kleinkram.api.routes.get_project(client, project_query, exact_match=True)
    except kleinkram.errors.ProjectNotFound:
        return True
    return False


def _validate_project_name(client: AuthenticatedClient, project_name: str, description: str) -> None:
    error = get_name_validation_error(project_name, "Project name")
    if error:
        raise kleinkram.errors.ProjectValidationError(error)

    if not _project_name_is_available(client, project_name):
        raise kleinkram.errors.ProjectExists(f"Project with name: `{project_name}` already exists")

    if not description:
        raise kleinkram.errors.ProjectValidationError("Project description is required")


def _validate_docker_image(image_name: str) -> None:
    if len(image_name) > DOCKER_IMAGE_MAX_LENGTH:
        raise kleinkram.errors.TemplateValidationError(
            f"Invalid Docker image name: length exceeds {DOCKER_IMAGE_MAX_LENGTH} characters."
        )
    if not DOCKER_IMAGE_REGEX.match(image_name):
        raise kleinkram.errors.TemplateValidationError(
            f"Invalid Docker image name: '{image_name}' does not match the required format."
        )


def _validate_docker_namespace(image_name: str) -> None:
    # keep in sync with isImageInDockerNamespace in packages/validation
    # `VITE_DOCKER_HUB_NAMESPACE` is the old name
    namespace = ""
    for variable in ("DOCKER_HUB_NAMESPACE", "VITE_DOCKER_HUB_NAMESPACE"):
        namespace = namespace or os.environ.get(variable, "").strip().rstrip("/")
    if not namespace:
        return
    if not DOCKER_HUB_NAMESPACE_REGEX.match(namespace) or namespace == "localhost":
        raise kleinkram.errors.TemplateValidationError(
            f"Invalid DOCKER_HUB_NAMESPACE '{namespace}': must be a single Docker Hub namespace."
        )
    if not image_name.startswith(f"{namespace}/"):
        raise kleinkram.errors.TemplateValidationError(f"Image name must start with '{namespace}/'")


def _validate_access_rights(access_rights: int) -> None:
    if access_rights not in ALLOWED_ACCESS_RIGHTS:
        raise kleinkram.errors.TemplateValidationError(
            f"Invalid access rights: {access_rights}. Allowed values are {sorted(ALLOWED_ACCESS_RIGHTS)}."
        )


def _validate_resource_limits(
    *,
    cpu_cores: int,
    cpu_memory_gb: int,
    gpu_memory_gb: int,
    max_runtime_minutes: int,
) -> None:
    if cpu_cores <= 0:
        raise ValueError("CPU cores must be greater than 0")
    if cpu_memory_gb <= 0:
        raise ValueError("CPU memory must be greater than 0")
    if gpu_memory_gb <= 0 and gpu_memory_gb != -1:
        raise ValueError("GPU memory must be greater than 0 or -1")
    if max_runtime_minutes <= 0:
        raise ValueError("Max runtime must be greater than 0")


def _template_name_is_available(client: AuthenticatedClient, template_name: str) -> bool:
    resp = client.get("/templates/availability", params={"name": template_name})
    resp.raise_for_status()
    return resp.json().get("available", False)


def _validate_template_name(client: AuthenticatedClient, template_name: str, description: str) -> None:
    error = get_name_validation_error(template_name, "Template name")
    if error:
        raise kleinkram.errors.TemplateValidationError(error)

    if not _template_name_is_available(client, template_name):
        raise kleinkram.errors.TemplateExists(f"Template with name: `{template_name}` already exists")

    if not description:
        raise kleinkram.errors.TemplateValidationError("Template description is required")


def _validate_template_existence(client: AuthenticatedClient, template_id: UUID) -> None:
    _ = kleinkram.api.routes.get_template(client, template_id)


def _validate_trigger_type_and_config(type_: TriggerType, config: TriggerConfig) -> None:
    if type_ == TriggerType.FILE and not isinstance(config, FileConfig):
        raise kleinkram.errors.TriggerValidationError("Config not valid for trigger type FILE, expected FileConfig")
    if type_ == TriggerType.TIME and not isinstance(config, TimeConfig):
        raise kleinkram.errors.TriggerValidationError("Config not valid for trigger type TIME, expected TimeConfig")
    if type_ == TriggerType.WEBHOOK and not isinstance(config, WebhookConfig):
        raise kleinkram.errors.TriggerValidationError("Config not valid for trigger type WEBHOOK, expected WebhookConfig")
    if type_ == TriggerType.ACTION_COMPLETED and not isinstance(config, ActionCompletedConfig):
        raise kleinkram.errors.TriggerValidationError(
            "Config not valid for trigger type ACTION_COMPLETED, expected ActionCompletedConfig"
        )
    if isinstance(config, ActionCompletedConfig) and not config.states:
        raise kleinkram.errors.TriggerValidationError("ActionCompletedConfig needs at least one state")


def _validate_trigger_name(
    client: AuthenticatedClient, trigger_name: str, mission_uuid: UUID, update_trigger_uuid: Optional[UUID] = None
) -> None:
    error = get_name_validation_error(trigger_name, "Trigger name")
    if error:
        raise kleinkram.errors.TriggerValidationError(error)

    _raise_if_trigger_name_taken(client, trigger_name, mission_uuid, update_trigger_uuid)


def _raise_if_trigger_name_taken(
    client: AuthenticatedClient, trigger_name: str, mission_uuid: UUID, update_trigger_uuid: Optional[UUID] = None
) -> None:
    if not _trigger_name_is_available(client, trigger_name, mission_uuid, update_trigger_uuid):
        raise kleinkram.errors.TriggerValidationError(
            f"Trigger with name: `{trigger_name}` already exists in mission: "
            f"{mission_uuid}. Trigger names must be unique within a mission."
        )


def _trigger_name_is_available(
    client: AuthenticatedClient, trigger_name: str, mission_uuid: UUID, update_trigger_uuid: Optional[UUID] = None
) -> bool:
    triggers = kleinkram.api.routes.get_triggers(client, TriggerQuery(mission_uuid=mission_uuid))
    for trigger in triggers:
        if trigger.name == trigger_name and (update_trigger_uuid is None or trigger.uuid != update_trigger_uuid):
            return False
    return True


def _validate_mission_created(client: AuthenticatedClient, project_id: str, mission_name: str) -> None:
    """
    validate that a mission is successfully created
    """
    mission_ids, mission_patterns = split_args([mission_name])
    project_ids, project_patterns = split_args([project_id])

    project_query = ProjectQuery(ids=project_ids, patterns=project_patterns)
    mission_query = MissionQuery(
        ids=mission_ids,
        patterns=mission_patterns,
        project_query=project_query,
    )
    try:
        with tempfile.NamedTemporaryFile(suffix=".mcap", delete=False) as tmp:
            tmp.write(b"dummy content")
            tmp_path = Path(tmp.name)

        upload(
            client=client,
            query=mission_query,
            file_paths=[tmp_path],
        )

        file_query = FileQuery(
            ids=[],
            patterns=[tmp_path.name],
            mission_query=mission_query,
        )
        file_parsed = kleinkram.api.routes.get_file(client, file_query)

        delete_files(client=client, file_ids=[file_parsed.id])

    except Exception as e:
        raise kleinkram.errors.MissionValidationError(f"Mission validation failed: {e}")

    finally:
        if tmp_path.exists():
            tmp_path.unlink()


def _validate_metadata_value(value, datatype) -> None:
    if datatype == "NUMBER":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            try:
                float(value)
            except (TypeError, ValueError):
                raise kleinkram.errors.InvalidMissionMetadata(f"Value '{value}' is not a valid NUMBER")
    elif datatype == "BOOLEAN":
        if not isinstance(value, bool) and str(value).lower() not in {"true", "false"}:
            raise kleinkram.errors.InvalidMissionMetadata(
                f"Value '{value}' is not a valid BOOLEAN (expected 'true' or 'false')"
            )
    else:
        pass


def _get_project_metadata_fields(client: AuthenticatedClient, project_id: UUID) -> Dict[str, Tuple[UUID, str]]:
    """\
    the metadata fields of a project, keyed by lower-case name

    every project owns its fields and names are unique per project ignoring
    case, so one request resolves any number of names exactly
    """
    resp = client.get(kleinkram.api.routes.PROJECT_METADATA_TYPES.format(project_id))
    resp.raise_for_status()
    return {str(field["name"]).lower(): (UUID(field["uuid"]), str(field["datatype"])) for field in resp.json()}


def _get_metadata_map(
    client: AuthenticatedClient, project_id: UUID, metadata: Mapping[str, MetadataPayloadValue]
) -> Dict[UUID, MetadataPayloadValue]:
    """\
    key `metadata` by the uuid of the project's field with that name
    """
    if not metadata:
        return {}
    fields = _get_project_metadata_fields(client, project_id)
    unknown = [key for key in metadata if key.lower() not in fields]
    if unknown:
        names = ", ".join(sorted(fields)) or "none"
        raise kleinkram.errors.InvalidMissionMetadata(
            f"not a metadata field of this project: {', '.join(unknown)} (fields: {names})"
        )
    ret = {}
    for key, val in metadata.items():
        metadata_type_id, metadata_datatype = fields[key.lower()]
        _validate_metadata_value(val, metadata_datatype)
        ret[metadata_type_id] = val
    return ret
