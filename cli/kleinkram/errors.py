from __future__ import annotations

from typing import Any
from typing import Mapping
from typing import Optional
from typing import Sequence
from uuid import UUID

LOGIN_MESSAGE = "Please login using `klein login`."
UPDATE_MESSAGE = "Please update your CLI using `pip install --upgrade kleinkram`."


class ParsingError(Exception): ...


class InvalidFileQuery(Exception): ...


class InvalidMissionQuery(Exception): ...


class InvalidProjectQuery(Exception): ...


class MissionExists(Exception): ...


class ProjectExists(Exception): ...


class NotFound(Exception):
    """\
    something the user named does not exist, or they cannot see it

    `name` is what was looked up (`'m1'`, `with id ...`) and `parent` where
    (`in project 'p'`); `suggestions` are existing names close to it, `advice`
    an extra line such as how to create it. The CLI fills in `suggestions` and
    `list_command` when it shows the error, see `kleinkram.cli._not_found`.
    `query` is the lookup that failed, `exact_match` whether names had to match
    in full.
    """

    kind = "resource"

    def __init__(
        self,
        message: Optional[str] = None,
        *,
        name: Optional[str] = None,
        parent: Optional[str] = None,
        query: Any = None,
        exact_match: bool = False,
        suggestions: Sequence[str] = (),
        list_command: Optional[str] = None,
        advice: Optional[str] = None,
    ) -> None:
        self.name = name
        self.parent = parent
        self.query = query
        self.exact_match = exact_match
        self.suggestions = list(suggestions)
        self.list_command = list_command
        self.advice = advice
        super().__init__(message or self.summary)

    @property
    def summary(self) -> str:
        parts = [f"No {self.kind}"]
        if self.name:
            parts.append(self.name)
        if self.parent:
            parts.append(self.parent)
        return " ".join(parts) + "."


class NoMatchingResources(ValueError):
    """the server found nothing for the project or mission names of a listing"""


class MissionNotFound(NotFound):
    kind = "mission"


class ProjectNotFound(NotFound):
    kind = "project"


class FileNotFound(NotFound):
    kind = "file"


class AccessDenied(Exception): ...


class NotSupportedByServer(Exception): ...


class InvalidCLIVersion(Exception): ...


class FileTypeNotSupported(Exception): ...


class FileNameNotSupported(Exception): ...


class McapSummaryUnavailable(Exception):
    """The remote file has no readable summary section, or is not an MCAP at all."""


class DatatypeNotSupported(Exception): ...


class InvalidMissionMetadata(Exception): ...


class MissionValidationError(Exception): ...


class ProjectValidationError(Exception): ...


class NotAuthenticated(Exception):
    def __init__(self) -> None:
        super().__init__(LOGIN_MESSAGE)


USER_DISABLED_ERROR_CODE = "user_disabled"


class AccountDisabled(NotAuthenticated):
    """an admin disabled the account behind the session or API key; signing in again does not help"""

    def __init__(self, message: str) -> None:
        Exception.__init__(self, message)


NO_ENDPOINT_MESSAGE = (
    "No Kleinkram server configured. Run `klein login <url>` with the address of your "
    "Kleinkram web app, e.g. `klein login https://datasets.example.org`."
)


class NoEndpointConfigured(Exception):
    def __init__(self) -> None:
        super().__init__(NO_ENDPOINT_MESSAGE)


ENV_OVERRIDE_MESSAGE = (
    "The server is set by KLEINKRAM_API_ENDPOINT and KLEINKRAM_S3_ENDPOINT (and the login by "
    "KLEINKRAM_API_KEY), so `klein {command}` would not change the saved config. To change it, "
    "first unset these environment variables."
)


class EnvOverrideActive(Exception):
    def __init__(self, command: str) -> None:
        super().__init__(ENV_OVERRIDE_MESSAGE.format(command=command))


class ServerDiscoveryError(Exception): ...


class HostNotFound(NotFound, ValueError):
    """a saved server name that is not in the config; also a `ValueError`, which `klein endpoint` catches"""

    kind = "saved server"


class UpdateCLIVersion(Exception):
    def __init__(self) -> None:
        super().__init__(UPDATE_MESSAGE)


class ExecutionNotFound(NotFound):
    kind = "execution"


class ExecutionValidationError(Exception): ...


class TemplateNotFound(NotFound):
    kind = "template"


class TemplateExists(Exception): ...


class TemplateValidationError(Exception): ...


class TemplateDeletionError(Exception): ...


class TriggerValidationError(Exception): ...


class TriggerNotFound(NotFound):
    kind = "trigger"


class InsufficientStorageError(Exception): ...


class TransferCanceledError(Exception):
    """Raised inside worker threads when the cancel_event is set."""

    pass


TRANSFER_RESULT_ATTR = "transfer_result"


def transfer_interrupted(result: Any) -> KeyboardInterrupt:
    """The exception `upload_files`/`download_files` raise on Ctrl+C, once cleanup is done.

    It is a plain `KeyboardInterrupt`, not a subclass: CPython only exits
    with 130 (by re-raising SIGINT) for that exact type, and a shell loop
    around a script only stops when the script died of SIGINT. What finished
    before the interrupt (an `UploadResult` or `DownloadResult`) is attached
    as `transfer_result`; read it with `get_transfer_result`.
    """
    exc = KeyboardInterrupt("transfer interrupted by user")
    setattr(exc, TRANSFER_RESULT_ATTR, result)
    return exc


def get_transfer_result(exc: BaseException) -> Optional[Any]:
    """The partial result attached by `transfer_interrupted` or `copy_interrupted`, or None."""
    return getattr(exc, TRANSFER_RESULT_ATTR, None)


class FileCopyError(Exception):
    """Some copies of `copy_files` failed; the others are finished.

    `file_ids` are the ids of all copies in the order of the request, `failed`
    maps the ids of the failed ones to the reason.
    """

    def __init__(self, file_ids: Sequence[UUID], failed: Mapping[UUID, str]) -> None:
        self.file_ids = list(file_ids)
        self.failed = dict(failed)
        reasons = "\n".join(f"  {file_id}: {reason}" for file_id, reason in self.failed.items())
        super().__init__(f"{len(self.failed)} of {len(self.file_ids)} copies failed:\n{reasons}")


class FileCopyStatusUnknown(Exception):
    """`copy_files` could not check its copies; they continue on the server.

    `file_ids` are the ids of all copies in the order of the request.
    """

    def __init__(self, file_ids: Sequence[UUID]) -> None:
        self.file_ids = list(file_ids)
        super().__init__(
            f"could not check the copies, but they continue on the server. "
            f"Do not copy again, check these files later: {', '.join(map(str, self.file_ids))}"
        )


def copy_interrupted(file_ids: Sequence[UUID]) -> KeyboardInterrupt:
    """The exception `copy_files` raises on Ctrl+C while it waits for the copies.

    Like `transfer_interrupted`; the ids of all copies are attached, read them
    with `get_transfer_result`.
    """
    exc = KeyboardInterrupt("stopped waiting, the copy continues on the server")
    setattr(exc, TRANSFER_RESULT_ATTR, list(file_ids))
    return exc


class NotInsideAction(Exception): ...
