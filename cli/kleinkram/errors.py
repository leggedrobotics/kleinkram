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


class MissionNotFound(Exception): ...


class ProjectNotFound(Exception): ...


class FileNotFound(Exception): ...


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


NO_ENDPOINT_MESSAGE = (
    "No Kleinkram server configured. Run `klein login <url>` with the address of your "
    "Kleinkram web app, e.g. `klein login https://datasets.example.org`."
)


class NoEndpointConfigured(Exception):
    def __init__(self) -> None:
        super().__init__(NO_ENDPOINT_MESSAGE)


ENV_OVERRIDE_MESSAGE = (
    "The server is set by KLEINKRAM_API_ENDPOINT and KLEINKRAM_S3_ENDPOINT (and the login by "
    "KLEINKRAM_API_KEY), so `klein {command}` would not change the saved login. To change the saved "
    "login instead, first unset these environment variables."
)


class EnvOverrideActive(Exception):
    def __init__(self, command: str) -> None:
        super().__init__(ENV_OVERRIDE_MESSAGE.format(command=command))


class ServerDiscoveryError(Exception): ...


class UpdateCLIVersion(Exception):
    def __init__(self) -> None:
        super().__init__(UPDATE_MESSAGE)


class ExecutionNotFound(Exception): ...


class ExecutionValidationError(Exception): ...


class TemplateNotFound(Exception): ...


class TemplateExists(Exception): ...


class TemplateValidationError(Exception): ...


class TemplateDeletionError(Exception): ...


class TriggerValidationError(Exception): ...


class TriggerNotFound(Exception): ...


class InsufficientStorageError(Exception): ...


class TransferCancelledError(Exception):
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
