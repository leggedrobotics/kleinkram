from __future__ import annotations

import warnings
from dataclasses import dataclass
from dataclasses import field
from datetime import datetime
from enum import Enum
from enum import IntEnum
from pathlib import Path
from typing import Any
from typing import Dict
from typing import List
from typing import Mapping
from typing import Optional
from typing import Tuple
from typing import Union
from uuid import UUID


class MetadataValueType(str, Enum):
    LOCATION = "LOCATION"  # string
    STRING = "STRING"  # string
    LINK = "LINK"  # string
    BOOLEAN = "BOOLEAN"  # bool
    NUMBER = "NUMBER"  # float
    DATE = "DATE"  # date, `YYYY-MM-DD`


@dataclass(frozen=True)
class MetadataValue:
    value: str
    type_: MetadataValueType

    # uuid of the metadata type this value belongs to, as reported by the API;
    # `None` when the response did not carry it. Metadata type *names* are not
    # a safe key: resolving one goes through a substring search.
    type_id: Optional[UUID] = None


# a metadata value as it is sent to the API; numbers and booleans are sent as
# native JSON values so the API does not have to parse them out of a string
MetadataPayloadValue = Union[str, float, bool]


class FileState(str, Enum):
    OK = "OK"
    CORRUPTED = "CORRUPTED"
    UPLOADING = "UPLOADING"
    ERROR = "ERROR"
    CONVERTING = "CONVERTING"
    CONVERSION_ERROR = "CONVERSION_ERROR"
    LOST = "LOST"
    FOUND = "FOUND"
    CANCELED = "CANCELED"


@dataclass(frozen=True)
class Project:
    id: UUID
    name: str
    description: str
    created_at: datetime
    updated_at: datetime
    # names of the metadata types every mission of the project has to set
    required_metadata_types: List[str]

    @property
    def required_tags(self) -> List[str]:
        """\
        deprecated alias of `required_metadata_types`, removed in kleinkram 1.0.0
        """
        warnings.warn(
            "Project.required_tags is deprecated and will be removed in kleinkram 1.0.0, "
            "use Project.required_metadata_types instead.",
            DeprecationWarning,
            stacklevel=2,
        )
        return self.required_metadata_types


@dataclass(frozen=True)
class Mission:
    id: UUID
    name: str
    created_at: datetime
    updated_at: datetime
    project_id: UUID
    project_name: str
    metadata: Dict[str, MetadataValue] = field(default_factory=dict)
    number_of_files: int = 0
    size: int = 0
    # first and last message time over the mission's files; None when no file
    # has a recording time or the server does not report it
    recording_start: Optional[datetime] = None
    recording_end: Optional[datetime] = None
    # the file shown as the mission's README; None: its README.md, if any
    readme_file_id: Optional[UUID] = None


@dataclass(frozen=True)
class File:
    id: UUID
    name: str
    # None when the server has no hash for the file
    hash: Optional[str]
    size: int
    type_: str
    # deprecated: the recording start where known, the upload time otherwise;
    # use `recording_start` and `uploaded_at`
    date: datetime
    created_at: datetime
    updated_at: datetime
    mission_id: UUID
    mission_name: str
    project_id: UUID
    project_name: str
    categories: List[str] = field(default_factory=list)
    topics: List[str] = field(default_factory=list)
    state: FileState = FileState.OK
    state_comment: Optional[str] = None
    # first and last message time; None for files without wall-clock times
    recording_start: Optional[datetime] = None
    recording_end: Optional[datetime] = None
    # also known for recordings in simulation time, which have no recording start
    duration_seconds: Optional[float] = None
    # when the current version was uploaded; `created_at` is the first upload
    uploaded_at: Optional[datetime] = None


class UploadAction(str, Enum):
    """what `klein upload` would do with a local file, see `kleinkram.core.plan_upload`"""

    UPLOAD = "upload"
    # only with `--new-version`: the name is taken by a different file
    NEW_VERSION = "upload as new version"
    # a file with that name exists in the mission; the server refuses the
    # upload by name alone, so the local file is skipped in every case below
    SKIP_SAME = "skip, already uploaded"
    SKIP_DIFFERENT = "skip, name taken by a different file"
    SKIP_UNCHECKED = "skip, name taken (remote file not checkable)"


@dataclass(frozen=True)
class PlannedUpload:
    path: Path
    name: str
    size: int
    action: UploadAction
    remote_state: Optional[FileState] = None


@dataclass(frozen=True)
class UploadPlan:
    project_name: str
    mission_name: str
    mission_id: Optional[UUID]  # None if the mission would be created
    files: List[PlannedUpload]

    @property
    def creates_mission(self) -> bool:
        return self.mission_id is None


class ArtifactState(IntEnum):
    AWAITING_ACTION = 10
    UPLOADING = 20
    UPLOADED = 30
    ERROR = 40
    EXPIRED = 50


@dataclass(frozen=True)
class LogEntry:
    timestamp: datetime
    level: str
    message: str


@dataclass(frozen=True)
class Diagnostic:
    """A single finding an action reported about itself while running."""

    uuid: UUID
    severity: str
    message: str
    code: str | None
    file: str | None
    count: int
    created_at: datetime


@dataclass(frozen=True)
class Execution:
    uuid: UUID
    state: str
    state_cause: str | None
    artifact_url: str | None
    artifact_state: ArtifactState | None
    artifact_size: int | None
    created_at: datetime
    updated_at: datetime | None
    project_name: str
    mission_id: UUID
    mission_name: str
    template_id: UUID
    template_name: str
    logs: List[LogEntry] = field(default_factory=list)

    # Reported by backends that support action severity; None against older ones.
    severity: str | None = None
    failure_origin: str | None = None
    diagnostic_count: int = 0


@dataclass(frozen=True)
class ActionTemplate:
    uuid: UUID
    access_rights: int
    command: str
    cpu_cores: int
    cpu_memory_gb: int
    description: str
    entrypoint: str
    gpu_memory_gb: int
    image_name: str
    max_runtime_minutes: int
    created_at: datetime
    name: str
    version: str
    # who maintains the template, e.g. "Robotics (project)"; None for system
    # templates and templates whose owner was deleted
    owner: Optional[str] = None
    # "EVERYONE" or "OWNER"; None against backends without template ownership
    visibility: Optional[str] = None
    is_system: bool = False


@dataclass(frozen=True)
class TemplateOwner:
    """An owner the logged-in user may give a template: an access group or a project."""

    kind: str  # "GROUP" or "PROJECT"
    # None for a project the logged-in user cannot read
    uuid: Optional[UUID]
    name: Optional[str]
    personal: bool = False

    @property
    def label(self) -> str:
        if self.name is None:
            return "private project"
        if self.personal:
            return f"{self.name} (personal)"
        return f"{self.name} ({'project' if self.kind == 'PROJECT' else 'group'})"


# this is the file state for the verify command
class FileVerificationStatus(str, Enum):
    UPLOADED = "uploaded"
    UPLOADING = "uploading"
    COMPUTING_HASH = "computing hash"
    MISSING = "missing"
    MISMATCHED_HASH = "hash mismatch"
    MISMATCHED_SIZE = "size mismatch"
    UNKNOWN = "unknown"


class TriggerType(str, Enum):
    FILE = "FILE"
    WEBHOOK = "WEBHOOK"
    TIME = "TIME"
    ACTION_COMPLETED = "ACTION_COMPLETED"


class CompletionState(str, Enum):
    """Final state of an upstream action that starts an ACTION_COMPLETED trigger."""

    DONE = "DONE"
    FAILED = "FAILED"


class FileTriggerEvent(str, Enum):
    UPLOAD = "UPLOAD"
    RENAME = "RENAME"
    MOVE = "MOVE"
    DELETE = "DELETE"


# ---
# The attribute names of the following Config dataclasses match the keys of
# the corresponding API objects, which allows for easy parsing. Thus, if the
# key names of the API objects change, the attribute names of the dataclasses
# should be updated accordingly.
# ---


@dataclass(frozen=True)
class FileConfig:
    patterns: Tuple[str, ...] = field(default_factory=tuple)
    event: Tuple[FileTriggerEvent, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class TimeConfig:
    cron: str


# placeholder for future config options
@dataclass(frozen=True)
class WebhookConfig:
    extra_options: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ActionCompletedConfig:
    """Runs the trigger's template after an action of any version of `upstream_template_uuid` ends in `states`."""

    upstream_template_uuid: UUID
    states: Tuple[CompletionState, ...] = (CompletionState.DONE,)


TriggerConfig = FileConfig | TimeConfig | WebhookConfig | ActionCompletedConfig


@dataclass(frozen=True)
class ActionTrigger:
    uuid: UUID
    name: str
    description: str
    template_uuid: UUID
    template_name: Optional[str]
    mission_uuid: UUID
    type: TriggerType
    config: TriggerConfig
    creator_name: str
    creator_uuid: UUID
