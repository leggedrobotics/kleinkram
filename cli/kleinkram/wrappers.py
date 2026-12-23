"""\
this file contains wrappers around core functionality

these functions are meant to be exposed to the user, they
accept a more diverse set of arguments and handle the
conversion to the internal representation
"""

from __future__ import annotations

import logging
import warnings
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any
from typing import Collection
from typing import Dict
from typing import Iterator
from typing import List
from typing import Literal
from typing import Mapping
from typing import Optional
from typing import Sequence
from typing import Union
from typing import overload
from uuid import UUID

import kleinkram.api.file_transfer
import kleinkram.api.routes
import kleinkram.api_keys
import kleinkram.core
import kleinkram.naming
import kleinkram.utils
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.client import _owned_client
from kleinkram.api.file_transfer import DOWNLOAD_CONNECTIONS
from kleinkram.api.file_transfer import UPLOAD_WORKERS
from kleinkram.api.file_transfer import DownloadResult
from kleinkram.api.file_transfer import McapSlice
from kleinkram.api.file_transfer import OnFileProgressCb
from kleinkram.api.file_transfer import OnFileStartCb
from kleinkram.api.file_transfer import OnMessageCb
from kleinkram.api.file_transfer import OnOverallProgressCb
from kleinkram.api.file_transfer import UploadResult
from kleinkram.api.mcap_summary import McapInfo
from kleinkram.api.query import ExecutionQuery
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.api.query import TriggerQuery
from kleinkram.config import get_running_action_uuid
from kleinkram.errors import FileNameNotSupported
from kleinkram.errors import NotInsideAction
from kleinkram.models import ActionTemplate
from kleinkram.models import ActionTrigger
from kleinkram.models import Diagnostic
from kleinkram.models import Execution
from kleinkram.models import File
from kleinkram.models import Mission
from kleinkram.models import Project
from kleinkram.models import TriggerConfig
from kleinkram.models import TriggerType
from kleinkram.types import IdLike
from kleinkram.types import PathLike
from kleinkram.utils import parse_path_like
from kleinkram.utils import parse_uuid_like
from kleinkram.utils import singleton_list

logger = logging.getLogger(__name__)


@contextmanager
def _managed_client(client: Optional[AuthenticatedClient]) -> Iterator[AuthenticatedClient]:
    if client is not None:
        yield client
    else:
        with _owned_client(AuthenticatedClient()) as owned:
            yield owned


def _args_to_project_query(
    project_names: Optional[Sequence[str]] = None,
    project_ids: Optional[Sequence[IdLike]] = None,
) -> ProjectQuery:

    # verify types of passed arguments
    _verify_string_sequence("project_names", project_names)
    _verify_sequence("project_ids", project_ids)

    return ProjectQuery(
        ids=[parse_uuid_like(_id) for _id in project_ids or []],
        patterns=list(project_names or []),
    )


def _args_to_mission_query(
    mission_names: Optional[Sequence[str]] = None,
    mission_ids: Optional[Sequence[IdLike]] = None,
    project_names: Optional[Sequence[str]] = None,
    project_ids: Optional[Sequence[IdLike]] = None,
) -> MissionQuery:

    # verify types of passed arguments
    _verify_string_sequence("mission_names", mission_names)
    _verify_sequence("mission_ids", mission_ids)
    _verify_string_sequence("project_names", project_names)
    _verify_sequence("project_ids", project_ids)

    return MissionQuery(
        ids=[parse_uuid_like(_id) for _id in mission_ids or []],
        patterns=list(mission_names or []),
        project_query=_args_to_project_query(project_names=project_names, project_ids=project_ids),
    )


def _verify_sequence(arg_name: str, arg_value: Optional[Sequence[Any]]) -> None:
    """Verifies that an argument is either None, or a sequence."""
    if arg_value is not None:
        if not isinstance(arg_value, Sequence):
            raise TypeError(f"{arg_name} must be a Sequence, None, or empty array.")


def _verify_string_sequence(arg_name: str, arg_value: Optional[Sequence[Any]]) -> None:
    """Verifies that an argument is either None, an empty sequence, or a sequence of strings."""
    if arg_value is not None:
        if not isinstance(arg_value, Sequence):
            raise TypeError(f"{arg_name} must be a Sequence, None, or empty array.")
        if isinstance(arg_value, str):
            raise TypeError(f"{arg_name} cannot be a string, but a sequence of strings.")
        for item in arg_value:
            if not isinstance(item, str):
                raise TypeError(f"{arg_name} must contain strings only.")


def _args_to_file_query(
    file_names: Optional[Sequence[str]] = None,
    file_ids: Optional[Sequence[IdLike]] = None,
    mission_names: Optional[Sequence[str]] = None,
    mission_ids: Optional[Sequence[IdLike]] = None,
    project_names: Optional[Sequence[str]] = None,
    project_ids: Optional[Sequence[IdLike]] = None,
) -> FileQuery:

    # verify types of passed arguments
    _verify_string_sequence("file_names", file_names)
    _verify_sequence("file_ids", file_ids)
    _verify_string_sequence("mission_names", mission_names)
    _verify_sequence("mission_ids", mission_ids)
    _verify_string_sequence("project_names", project_names)
    _verify_sequence("project_ids", project_ids)

    return FileQuery(
        ids=[parse_uuid_like(_id) for _id in file_ids or []],
        patterns=list(file_names or []),
        mission_query=_args_to_mission_query(
            mission_names=mission_names,
            mission_ids=mission_ids,
            project_names=project_names,
            project_ids=project_ids,
        ),
    )


def download(
    *,
    file_ids: Optional[Sequence[IdLike]] = None,
    file_names: Optional[Sequence[str]] = None,
    mission_ids: Optional[Sequence[IdLike]] = None,
    mission_names: Optional[Sequence[str]] = None,
    project_ids: Optional[Sequence[IdLike]] = None,
    project_names: Optional[Sequence[str]] = None,
    dest: PathLike,
    nested: bool = False,
    overwrite: bool = False,
    allow_corrupt_files: bool = False,
    topics: Optional[Sequence[str]] = None,
    start_time: Optional[int] = None,
    end_time: Optional[int] = None,
    attachments: bool = False,
    attachments_only: bool = False,
    concurrency: int = DOWNLOAD_CONNECTIONS,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
    client: Optional[AuthenticatedClient] = None,
) -> DownloadResult:
    """Download files, optionally fetching only part of each `.mcap`.

    Passing any of `topics`, `start_time` or `end_time` turns this into a
    partial download: each `.mcap` is read through its own index over HTTP range
    requests, and only the selected messages are transferred. Files that are
    not `.mcap` cannot be sliced and are skipped, and an existing local file is
    only replaced by a slice when `overwrite` is set.

    `start_time` and `end_time` are nanoseconds since the epoch, matching MCAP
    log times; `start_time` is inclusive and `end_time` exclusive.

    In uncompressed chunks each message is fetched on its own, so both filters
    cut the transfer. Compressed chunks can only be fetched whole: there a time
    window still saves bandwidth, because chunks are ordered by log time, but
    `topics` alone usually does not, since a chunk normally holds several
    topics.

    `concurrency` is the number of connections to the storage server, shared by
    all files: a large file is fetched in parts over all of them, small files
    several at a time.

    `attachments=True` also saves the files embedded in each `.mcap` into a
    folder `<name>_attachments` next to it, keeping the folders in the
    attachment names; `attachments_only=True` saves only that folder. Each
    attachment is read from the recording on its own and checked against the
    CRC stored with it. `DownloadResult.attachments_saved`,
    `attachments_present` and `attachments_not_done` count them.

    On Ctrl+C, running downloads stop, partial files are removed, and
    `KeyboardInterrupt` is re-raised. What finished before the interrupt is
    available via `kleinkram.errors.get_transfer_result(exc)`.
    """
    if isinstance(topics, str):
        # A bare string is a sequence too; without this, "/tf" would become
        # the topics "/", "t" and "f".
        topics = [topics]
    mcap_slice = McapSlice(
        topics=tuple(topics) if topics else None,
        start_time=start_time,
        end_time=end_time,
    )

    query = _args_to_file_query(
        file_names=file_names,
        file_ids=file_ids,
        mission_names=mission_names,
        mission_ids=mission_ids,
        project_names=project_names,
        project_ids=project_ids,
    )
    with _managed_client(client) as client:
        return kleinkram.core.download(
            client=client,
            query=query,
            base_dir=parse_path_like(dest),
            nested=nested,
            overwrite=overwrite,
            allow_corrupt_files=allow_corrupt_files,
            mcap_slice=mcap_slice if mcap_slice else None,
            attachments=attachments,
            attachments_only=attachments_only,
            concurrency=concurrency,
            on_overall_progress_cb=on_overall_progress_cb,
            on_file_start_cb=on_file_start_cb,
            on_file_progress_cb=on_file_progress_cb,
            on_message_cb=on_message_cb,
        )


def inspect_file(
    file_id: IdLike,
    *,
    metadata: bool = False,
    client: Optional[AuthenticatedClient] = None,
) -> McapInfo:
    """Read what a remote `.mcap` says about itself, without downloading it.

    The header and summary section are fetched through HTTP range requests:
    topics with their types and message counts, the recorded time range,
    schemas, attachments, and how the chunks are stored. That is three requests
    and usually well under a percent of the file.

    `metadata=True` also reads the metadata records, at one request each.

    Times in the result are nanoseconds since the epoch, so `start_time` and
    `end_time` can be passed straight on to `download`.
    """
    with _managed_client(client) as client:
        file = kleinkram.api.routes.get_file(client, FileQuery(ids=[parse_uuid_like(file_id)]))
        return kleinkram.core.inspect_file(client=client, file=file, metadata=metadata)


def download_artifact(
    execution_id: IdLike,
    output_dir: Optional[PathLike] = None,
    filename: Optional[str] = None,
    extract: bool = False,
    verbose: bool = False,
    *,
    overwrite: bool = False,
    client: Optional[AuthenticatedClient] = None,
) -> str:
    """
    Download the artifacts (.tar.gz) for a finished execution.

    Args:
        execution_id: The ID of the execution to download artifacts for.
        output_dir: Directory to save the artifacts to (optional, defaults to current directory).
        filename: Filename to save the artifact as (optional, must end in .tar.gz).
        extract: Extract the archive into a folder named after it, next to the archive.
        verbose: Print progress and extraction info.
        overwrite: Replace that folder if it already exists; otherwise raise FileExistsError.

    Returns:
        The path where the artifact was saved (or extracted).
    """
    with _managed_client(client) as client:
        return kleinkram.core.download_artifact(
            client=client,
            execution_id=parse_uuid_like(execution_id),
            output_dir=str(output_dir) if output_dir else None,
            filename=filename,
            extract=extract,
            overwrite=overwrite,
            verbose=verbose,
        )


def list_files(
    *,
    file_ids: Optional[Sequence[IdLike]] = None,
    file_names: Optional[Sequence[str]] = None,
    mission_ids: Optional[Sequence[IdLike]] = None,
    mission_names: Optional[Sequence[str]] = None,
    project_ids: Optional[Sequence[IdLike]] = None,
    project_names: Optional[Sequence[str]] = None,
    client: Optional[AuthenticatedClient] = None,
) -> List[File]:
    query = _args_to_file_query(
        file_names=file_names,
        file_ids=file_ids,
        mission_names=mission_names,
        mission_ids=mission_ids,
        project_names=project_names,
        project_ids=project_ids,
    )
    with _managed_client(client) as client:
        return list(kleinkram.api.routes.get_files(client, query))


def list_missions(
    *,
    mission_ids: Optional[Sequence[IdLike]] = None,
    mission_names: Optional[Sequence[str]] = None,
    project_ids: Optional[Sequence[IdLike]] = None,
    project_names: Optional[Sequence[str]] = None,
    client: Optional[AuthenticatedClient] = None,
) -> List[Mission]:
    query = _args_to_mission_query(
        mission_names=mission_names,
        mission_ids=mission_ids,
        project_names=project_names,
        project_ids=project_ids,
    )
    with _managed_client(client) as client:
        return list(kleinkram.api.routes.get_missions(client, query))


def list_projects(
    *,
    project_ids: Optional[Sequence[IdLike]] = None,
    project_names: Optional[Sequence[str]] = None,
    client: Optional[AuthenticatedClient] = None,
) -> List[Project]:
    query = _args_to_project_query(
        project_names=project_names,
        project_ids=project_ids,
    )
    with _managed_client(client) as client:
        return list(kleinkram.api.routes.get_projects(client, query))


def list_templates(*, latest_only: bool = True, client: Optional[AuthenticatedClient] = None) -> List[ActionTemplate]:
    with _managed_client(client) as client:
        return kleinkram.core.list_templates(client, latest_only=latest_only)


def list_executions(
    *,
    project_uuid: Optional[IdLike] = None,
    mission_uuid: Optional[IdLike] = None,
    template_name: Optional[str] = None,
    client: Optional[AuthenticatedClient] = None,
) -> List[Execution]:

    query = ExecutionQuery(
        project_uuid=parse_uuid_like(project_uuid) if project_uuid else None,
        mission_uuid=parse_uuid_like(mission_uuid) if mission_uuid else None,
        template_name=template_name,
    )

    with _managed_client(client) as client:
        return list(kleinkram.api.routes.get_executions(client, query=query))


def list_triggers(
    *,
    client: Optional[AuthenticatedClient] = None,
    mission_uuid: Optional[IdLike] = None,
) -> List[ActionTrigger]:
    query = TriggerQuery(
        mission_uuid=parse_uuid_like(mission_uuid) if mission_uuid else None,
    )
    with _managed_client(client) as client:
        return list(kleinkram.api.routes.get_triggers(client, query=query))


def get_trigger(
    trigger_uuid: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> ActionTrigger:
    """\
    get detailed information for a specific trigger by its uuid
    """
    with _managed_client(client) as client:
        return kleinkram.api.routes.get_trigger(client, parse_uuid_like(trigger_uuid))


@overload
def upload(
    *,
    mission_name: str,
    project_name: str,
    files: Sequence[PathLike],
    create: bool = False,
    fix_filenames: bool = False,
    new_version: bool = False,
    workers: int = UPLOAD_WORKERS,
    metadata: Optional[Dict[str, str]] = None,
    ignore_missing_metadata: bool = False,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UploadResult: ...


@overload
def upload(
    *,
    mission_id: IdLike,
    files: Sequence[PathLike],
    create: Literal[False] = False,
    fix_filenames: bool = False,
    new_version: bool = False,
    workers: int = UPLOAD_WORKERS,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UploadResult: ...


@overload
def upload(
    *,
    mission_name: str,
    project_id: IdLike,
    files: Sequence[PathLike],
    create: bool = False,
    fix_filenames: bool = False,
    new_version: bool = False,
    workers: int = UPLOAD_WORKERS,
    metadata: Optional[Dict[str, str]] = None,
    ignore_missing_metadata: bool = False,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UploadResult: ...


def upload(
    *,
    mission_name: Optional[str] = None,
    mission_id: Optional[IdLike] = None,
    project_name: Optional[str] = None,
    project_id: Optional[IdLike] = None,
    files: Sequence[PathLike],
    create: bool = False,
    fix_filenames: bool = False,
    new_version: bool = False,
    workers: int = UPLOAD_WORKERS,
    metadata: Optional[Dict[str, str]] = None,
    ignore_missing_metadata: bool = False,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UploadResult:
    """Upload files to a mission.

    A file whose name is already taken in the mission is skipped. If its
    content differs from the file in the mission, it is listed in
    `UploadResult.conflicts`: it was NOT uploaded. Files that could not be
    compared (the file in the mission is not processed yet, or the mission
    could not be read) are listed in `UploadResult.unchecked`.

    With `new_version`, such a file is uploaded as a new version of the file in
    the mission instead. Files with unchanged content are still skipped.

    `workers` is how many files are uploaded at once.

    On Ctrl+C, running uploads stop and are canceled on the server, and
    `KeyboardInterrupt` is re-raised. What finished before the interrupt is
    available via `kleinkram.errors.get_transfer_result(exc)`.
    """
    parsed_file_paths = [parse_path_like(f) for f in files]
    if not fix_filenames:
        for file in parsed_file_paths:
            error = kleinkram.naming.get_file_name_validation_error(file.name)
            if error is not None:
                raise FileNameNotSupported(f"{file}: {error} (or pass fix_filenames=True)")

    query = _args_to_mission_query(
        mission_names=singleton_list(mission_name),
        mission_ids=singleton_list(mission_id),
        project_names=singleton_list(project_name),
        project_ids=singleton_list(project_id),
    )
    with _managed_client(client) as client:
        return kleinkram.core.upload(
            client=client,
            query=query,
            file_paths=parsed_file_paths,
            create=create,
            fix_filenames=fix_filenames,
            new_version=new_version,
            workers=workers,
            metadata=metadata,
            ignore_missing_metadata=ignore_missing_metadata,
            on_overall_progress_cb=on_overall_progress_cb,
            on_file_start_cb=on_file_start_cb,
            on_file_progress_cb=on_file_progress_cb,
            on_message_cb=on_message_cb,
        )


@overload
def verify(
    *,
    mission_name: str,
    project_name: str,
    files: Sequence[PathLike],
    check_file_hash: bool = True,
    check_file_size: bool = False,
    verbose: bool = False,
    client: Optional[AuthenticatedClient] = None,
) -> Dict[Path, kleinkram.core.FileVerificationStatus]: ...


@overload
def verify(
    *,
    mission_name: str,
    project_id: IdLike,
    files: Sequence[PathLike],
    check_file_hash: bool = True,
    check_file_size: bool = False,
    verbose: bool = False,
    client: Optional[AuthenticatedClient] = None,
) -> Dict[Path, kleinkram.core.FileVerificationStatus]: ...


@overload
def verify(
    *,
    mission_id: IdLike,
    files: Sequence[PathLike],
    check_file_hash: bool = True,
    check_file_size: bool = False,
    verbose: bool = False,
    client: Optional[AuthenticatedClient] = None,
) -> Dict[Path, kleinkram.core.FileVerificationStatus]: ...


def verify(
    *,
    mission_name: Optional[str] = None,
    mission_id: Optional[IdLike] = None,
    project_name: Optional[str] = None,
    project_id: Optional[IdLike] = None,
    files: Sequence[PathLike],
    check_file_hash: bool = True,
    check_file_size: bool = False,
    skip_hash: Optional[bool] = None,
    verbose: bool = False,
    client: Optional[AuthenticatedClient] = None,
) -> Dict[Path, kleinkram.core.FileVerificationStatus]:
    """\
    compares local files with the files of a mission

    `skip_hash` is deprecated, use `check_file_hash=False` instead
    """
    query = _args_to_mission_query(
        mission_names=singleton_list(mission_name),
        mission_ids=singleton_list(mission_id),
        project_names=singleton_list(project_name),
        project_ids=singleton_list(project_id),
    )

    if not isinstance(files, Sequence) or isinstance(files, (str, bytes)):
        raise TypeError("files must be a sequence of paths.")
    file_paths = [parse_path_like(f) for f in files]

    with _managed_client(client) as client:
        return kleinkram.core.verify(
            client=client,
            query=query,
            file_paths=file_paths,
            skip_hash=skip_hash,
            check_file_hash=check_file_hash,
            check_file_size=check_file_size,
            verbose=verbose,
        )


def create_mission(
    mission_name: str,
    project_id: IdLike,
    metadata: Dict[str, str],
    ignore_missing_metadata: bool = False,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    with _managed_client(client) as client:
        kleinkram.core.create_mission(
            client,
            parse_uuid_like(project_id),
            mission_name,
            metadata=metadata,
            ignore_missing_metadata=ignore_missing_metadata,
        )


def get_template_revisions(template_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> List[ActionTemplate]:
    """\
    get history/revisions for a specific template by its id
    """
    with _managed_client(client) as client:
        return list(kleinkram.api.routes.get_template_revisions(client, parse_uuid_like(template_id)))


def create_template_version(
    template_id: IdLike,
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
    client: Optional[AuthenticatedClient] = None,
) -> UUID:
    with _managed_client(client) as client:
        return kleinkram.core.create_template_version(
            client,
            template_id=parse_uuid_like(template_id),
            description=description,
            docker_image=docker_image,
            cpu_cores=cpu_cores,
            cpu_memory_gb=cpu_memory_gb,
            gpu_memory_gb=gpu_memory_gb,
            max_runtime_minutes=max_runtime_minutes,
            access_rights=access_rights,
            command=command,
            entrypoint=entrypoint,
        )


def create_template(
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
    *,
    client: Optional[AuthenticatedClient] = None,
) -> UUID:
    with _managed_client(client) as client:
        return kleinkram.core.create_template(
            client,
            name=name,
            description=description,
            docker_image=docker_image,
            cpu_cores=cpu_cores,
            cpu_memory_gb=cpu_memory_gb,
            gpu_memory_gb=gpu_memory_gb,
            max_runtime_minutes=max_runtime_minutes,
            access_rights=access_rights,
            command=command,
            entrypoint=entrypoint,
        )


def create_project(
    project_name: str,
    description: str,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> UUID:
    """\
    create a project, returns its id
    """
    with _managed_client(client) as client:
        return kleinkram.core.create_project(client, project_name, description)


def create_trigger(
    trigger_name: str,
    template_uuid: IdLike,
    mission_uuid: IdLike,
    type_: TriggerType,
    config: TriggerConfig,
    description: str = "",
    client: Optional[AuthenticatedClient] = None,
) -> UUID:
    with _managed_client(client) as client:
        return kleinkram.core.create_trigger(
            client=client,
            trigger_name=trigger_name,
            description=description,
            template_uuid=parse_uuid_like(template_uuid),
            mission_uuid=parse_uuid_like(mission_uuid),
            type_=type_,
            config=config,
        )


def update_file(
    file_id: IdLike,
    *,
    new_name: Optional[str] = None,
    date: Optional[datetime] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    rename a file

    fields that are not passed keep their current value. To move files to
    another mission, use `move_files`. `date` is deprecated: the server reads
    a file's recording time from its content and ignores it.
    """
    if date is not None:
        warnings.warn(
            "update_file(date=...) is deprecated, the server reads a file's recording time from its content "
            "and ignores the date",
            DeprecationWarning,
            stacklevel=2,
        )
    with _managed_client(client) as client:
        kleinkram.core.update_file(
            client=client,
            file_id=parse_uuid_like(file_id),
            new_name=new_name,
            date=date,
        )


def update_mission(
    mission_id: IdLike,
    metadata: Dict[str, str],
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    update a mission's metadata

    `metadata` is merged over the mission's existing metadata: fields that are
    not mentioned keep their current value.
    """
    with _managed_client(client) as client:
        kleinkram.core.update_mission(
            client=client,
            mission_id=parse_uuid_like(mission_id),
            metadata=metadata,
        )


def update_project(
    project_id: IdLike,
    description: Optional[str] = None,
    *,
    new_name: Optional[str] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    with _managed_client(client) as client:
        kleinkram.core.update_project(
            client=client,
            project_id=parse_uuid_like(project_id),
            description=description,
            new_name=new_name,
        )


def get_project_readme(project_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> Optional[str]:
    """\
    get the README of a project in Markdown, `None` if it has none
    """
    with _managed_client(client) as client:
        return kleinkram.api.routes.get_project_readme(client, parse_uuid_like(project_id))


def update_project_readme(project_id: IdLike, content: str, *, client: Optional[AuthenticatedClient] = None) -> None:
    """\
    set the README of a project (Markdown), replacing the current one
    """
    with _managed_client(client) as client:
        kleinkram.core.update_project_readme(client=client, project_id=parse_uuid_like(project_id), content=content)


def delete_project_readme(project_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> None:
    """\
    delete the README of a project
    """
    with _managed_client(client) as client:
        kleinkram.api.routes._delete_project_readme(client, parse_uuid_like(project_id))


def set_mission_readme_file(
    mission_id: IdLike, file_id: Optional[IdLike], *, client: Optional[AuthenticatedClient] = None
) -> None:
    """\
    show a Markdown file or PDF of the mission as its README; with `None`,
    its README.md is the README again
    """
    with _managed_client(client) as client:
        kleinkram.api.routes._set_mission_readme_file(
            client,
            parse_uuid_like(mission_id),
            parse_uuid_like(file_id) if file_id is not None else None,
        )


def update_trigger(
    trigger_uuid: IdLike,
    *,
    trigger_name: Optional[str] = None,
    description: Optional[str] = None,
    template_uuid: Optional[IdLike] = None,
    mission_uuid: Optional[IdLike] = None,
    type_: Optional[TriggerType] = None,
    config: Optional[TriggerConfig] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    with _managed_client(client) as client:
        kleinkram.core.update_trigger(
            client=client,
            trigger_uuid=parse_uuid_like(trigger_uuid),
            trigger_name=trigger_name,
            description=description,
            template_uuid=parse_uuid_like(template_uuid) if template_uuid else None,
            mission_uuid=parse_uuid_like(mission_uuid) if mission_uuid else None,
            type_=type_,
            config=config,
        )


def delete_files(
    file_ids: Collection[IdLike],
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    delete multiple files by their ids
    """
    with _managed_client(client) as client:
        kleinkram.core.delete_files(
            client=client,
            file_ids=[parse_uuid_like(_id) for _id in file_ids],
        )


def move_files(
    file_ids: Collection[IdLike],
    mission_id: IdLike,
    *,
    renames: Optional[Mapping[IdLike, str]] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    move files into another mission, which may belong to another project

    `renames` maps file ids to a new name in the target mission. on a name
    conflict nothing is moved
    """
    with _managed_client(client) as client:
        kleinkram.core.move_files(
            client=client,
            file_ids=[parse_uuid_like(_id) for _id in file_ids],
            mission_id=parse_uuid_like(mission_id),
            renames={parse_uuid_like(_id): name for _id, name in (renames or {}).items()},
        )


def copy_files(
    file_ids: Collection[IdLike],
    mission_id: IdLike,
    *,
    renames: Optional[Mapping[IdLike, str]] = None,
    wait: bool = True,
    client: Optional[AuthenticatedClient] = None,
) -> List[UUID]:
    """\
    copy files into another mission, the originals stay where they are

    returns the ids of the copies. `renames` maps file ids to a new name in
    the target mission. on a name conflict nothing is copied

    the server copies the data in the background. by default this waits for it
    and raises `FileCopyError` if some copies failed, or `FileCopyStatusUnknown`
    if the server cannot be asked; both have the ids of all copies as
    `file_ids`. with `wait=False` the copies can still be `UPLOADING` when this
    returns. Ctrl+C only stops the waiting, the ids are then available via
    `kleinkram.errors.get_transfer_result(exc)`
    """
    with _managed_client(client) as client:
        return kleinkram.core.copy_files(
            client=client,
            file_ids=[parse_uuid_like(_id) for _id in file_ids],
            mission_id=parse_uuid_like(mission_id),
            renames={parse_uuid_like(_id): name for _id, name in (renames or {}).items()},
            wait=wait,
        )


def delete_file(
    file_id: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    delete a single file by id
    """
    with _managed_client(client) as client:
        file = kleinkram.api.routes.get_file(client, FileQuery(ids=[parse_uuid_like(file_id)]))
        kleinkram.api.routes._delete_files(client, file_ids=[file.id], mission_id=file.mission_id)


def delete_template(
    template_id: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> bool:
    """
    returns True if the template was archived due to existing executions, False otherwise.
    """
    with _managed_client(client) as client:
        return kleinkram.core.delete_template(client=client, template_id=parse_uuid_like(template_id))


def _report(
    severity: str,
    message: str,
    *,
    code: Optional[str] = None,
    file: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    execution_id: Optional[IdLike] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    resolved = execution_id or get_running_action_uuid()
    if resolved is None:
        raise NotInsideAction("no action to report on: set KLEINKRAM_ACTION_UUID or pass execution_id explicitly")

    # Reporting must never be the thing that fails the run. The caller is in the
    # middle of the work the user actually asked for, so a network blip while
    # recording a warning would otherwise turn a `DONE`/`WARNING` into a
    # `FAILED` - the exact inversion these functions exist to avoid. Only
    # NotInsideAction above escapes, because that is a programming error the
    # caller can fix rather than a transport failure they cannot.
    try:
        with _managed_client(client) as client:
            kleinkram.core.report_diagnostic(
                client=client,
                execution_id=parse_uuid_like(resolved),
                severity=severity,
                message=message,
                code=code,
                file=file,
                details=details,
            )
    except Exception:
        logger.warning("could not report %s: %s", severity.lower(), message, exc_info=True)


def warn(
    message: str,
    *,
    code: Optional[str] = None,
    file: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    execution_id: Optional[IdLike] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    report a warning on the action this process is running inside

    the action still finishes successfully; it is shown as done with warnings.
    """
    _report(
        "WARNING",
        message,
        code=code,
        file=file,
        details=details,
        execution_id=execution_id,
        client=client,
    )


def fail(
    message: str,
    *,
    code: Optional[str] = None,
    file: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    execution_id: Optional[IdLike] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    report an error on the action this process is running inside

    this records the finding, it does not stop the action; exit non-zero to
    make the action itself fail.
    """
    _report(
        "ERROR",
        message,
        code=code,
        file=file,
        details=details,
        execution_id=execution_id,
        client=client,
    )


def info(
    message: str,
    *,
    code: Optional[str] = None,
    file: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    execution_id: Optional[IdLike] = None,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    """\
    record a note on the action without changing how the action is reported
    """
    _report(
        "INFO",
        message,
        code=code,
        file=file,
        details=details,
        execution_id=execution_id,
        client=client,
    )


def list_diagnostics(
    execution_id: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> List[Diagnostic]:
    """\
    the diagnostics an execution reported while it ran
    """
    with _managed_client(client) as client:
        diagnostics, _ = kleinkram.core.get_diagnostics(client=client, execution_id=parse_uuid_like(execution_id))
        return diagnostics


def delete_execution(
    execution_id: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    with _managed_client(client) as client:
        kleinkram.core.delete_execution(client=client, execution_id=parse_uuid_like(execution_id))


def delete_mission(
    mission_id: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    with _managed_client(client) as client:
        kleinkram.core.delete_mission(client=client, mission_id=parse_uuid_like(mission_id))


def delete_project(
    project_id: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    with _managed_client(client) as client:
        kleinkram.core.delete_project(client=client, project_id=parse_uuid_like(project_id))


def delete_trigger(
    trigger_uuid: IdLike,
    *,
    client: Optional[AuthenticatedClient] = None,
) -> None:
    with _managed_client(client) as client:
        kleinkram.core.delete_trigger(client=client, trigger_uuid=parse_uuid_like(trigger_uuid))


def get_file(file_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> File:
    """\
    get a file by its id
    """
    with _managed_client(client) as client:
        return kleinkram.api.routes.get_file(client, FileQuery(ids=[parse_uuid_like(file_id)]))


def get_template(template_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> ActionTemplate:
    """\
    get detailed information for a specific template by its id
    """
    with _managed_client(client) as client:
        return kleinkram.api.routes.get_template(client, parse_uuid_like(template_id))


def get_execution(execution_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> Execution:
    """\
    get detailed information and logs for a specific execution by its id
    """
    with _managed_client(client) as client:
        return kleinkram.api.routes.get_execution(client, parse_uuid_like(execution_id))


def get_mission(mission_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> Mission:
    """\
    get a mission by its id
    """
    with _managed_client(client) as client:
        return kleinkram.api.routes.get_mission(client, MissionQuery(ids=[parse_uuid_like(mission_id)]))


def get_project(project_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> Project:
    """\
    get a project by its id
    """
    with _managed_client(client) as client:
        return kleinkram.api.routes.get_project(client, ProjectQuery(ids=[parse_uuid_like(project_id)]))


@overload
def launch_execution(
    template: Union[str, IdLike],
    *,
    mission_name: str,
    project_name: str,
    client: Optional[AuthenticatedClient] = None,
) -> UUID: ...


@overload
def launch_execution(
    template: Union[str, IdLike],
    *,
    mission_id: IdLike,
    client: Optional[AuthenticatedClient] = None,
) -> UUID: ...


@overload
def launch_execution(
    template: Union[str, IdLike],
    *,
    mission_name: str,
    project_id: IdLike,
    client: Optional[AuthenticatedClient] = None,
) -> UUID: ...


def launch_execution(
    template: Union[str, IdLike],
    *,
    mission_name: Optional[str] = None,
    mission_id: Optional[IdLike] = None,
    project_name: Optional[str] = None,
    project_id: Optional[IdLike] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UUID:
    """
    Launch a new execution from an action template.
    """
    query = _args_to_mission_query(
        mission_names=singleton_list(mission_name),
        mission_ids=singleton_list(mission_id),
        project_names=singleton_list(project_name),
        project_ids=singleton_list(project_id),
    )

    with _managed_client(client) as client:
        return kleinkram.core.launch_execution(
            client=client,
            mission_query=query,
            template=template,
        )


@overload
def run_script(
    script: Union[str, Path],
    *,
    mission_name: str,
    project_name: str,
    max_runtime_hours: Optional[float] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UUID: ...


@overload
def run_script(
    script: Union[str, Path],
    *,
    mission_id: IdLike,
    max_runtime_hours: Optional[float] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UUID: ...


@overload
def run_script(
    script: Union[str, Path],
    *,
    mission_name: str,
    project_id: IdLike,
    max_runtime_hours: Optional[float] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UUID: ...


def run_script(
    script: Union[str, Path],
    *,
    mission_name: Optional[str] = None,
    mission_id: Optional[IdLike] = None,
    project_name: Optional[str] = None,
    project_id: Optional[IdLike] = None,
    max_runtime_hours: Optional[float] = None,
    client: Optional[AuthenticatedClient] = None,
) -> UUID:
    """
    Run a single Python file as an action, without building an image.

    The file is stored by Kleinkram and executed by the shared script runner image,
    which ships a fixed dependency set. `max_runtime_hours` may only lower the runtime
    budget the script runner template allows, never raise it.
    """
    query = _args_to_mission_query(
        mission_names=singleton_list(mission_name),
        mission_ids=singleton_list(mission_id),
        project_names=singleton_list(project_name),
        project_ids=singleton_list(project_id),
    )

    with _managed_client(client) as client:
        return kleinkram.core.run_script(
            client=client,
            mission_query=query,
            script_path=Path(script),
            max_runtime_hours=max_runtime_hours,
        )


def list_api_keys(*, client: Optional[AuthenticatedClient] = None) -> List[kleinkram.api_keys.ApiKey]:
    """\
    your personal API keys: the active ones, then those revoked or expired in
    the last 30 days
    """
    with _managed_client(client) as client:
        return kleinkram.api_keys.list_api_keys(client)


def create_api_key(
    name: str,
    *,
    project_ids: Optional[Sequence[IdLike]] = None,
    mission_ids: Optional[Sequence[IdLike]] = None,
    all_projects: bool = False,
    permission: Union[kleinkram.api_keys.Permission, str] = "read",
    expires_in_days: int = 30,
    client: Optional[AuthenticatedClient] = None,
) -> kleinkram.api_keys.CreatedApiKey:
    """\
    create a personal API key; `.key` of the result is the key itself, which
    the server cannot show again

    the key reaches `all_projects` or the given projects and missions, never
    with more than `permission` (read, create, write or delete) nor more than
    your own access; it needs a regular login, a key cannot create keys
    """
    level = (
        permission
        if isinstance(permission, kleinkram.api_keys.Permission)
        else kleinkram.api_keys.Permission[permission.upper()]
    )
    with _managed_client(client) as client:
        return kleinkram.api_keys.create_api_key(
            client,
            name=name,
            expires_at=kleinkram.api_keys.expiry_in_days(expires_in_days),
            permission=level,
            all_projects=all_projects,
            project_ids=[parse_uuid_like(i) for i in project_ids or []],
            mission_ids=[parse_uuid_like(i) for i in mission_ids or []],
        )


def revoke_api_key(api_key_id: IdLike, *, client: Optional[AuthenticatedClient] = None) -> None:
    """\
    revoke a personal API key; scripts that use it stop working at once
    """
    with _managed_client(client) as client:
        kleinkram.api_keys.revoke_api_key(client, parse_uuid_like(api_key_id))
