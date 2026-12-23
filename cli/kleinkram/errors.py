from __future__ import annotations

import re
from typing import Any
from typing import Mapping
from typing import Optional
from typing import Sequence
from uuid import UUID

import httpx

LOGIN_MESSAGE = "Please login using `klein login`."
UPDATE_MESSAGE = "Please update your CLI using `pip install --upgrade kleinkram`."

REQUEST_ID_HEADER = "x-request-id"
_REQUEST_ID = re.compile(r"[0-9a-f]{32}")


def extract_request_id(response: Optional[httpx.Response]) -> Optional[str]:
    """\
    the request ID the server gave a response: the `X-Request-Id` header, or
    `requestId` in a JSON error body when a proxy dropped the header
    """
    if response is None:
        return None
    header = response.headers.get(REQUEST_ID_HEADER)
    if isinstance(header, str) and _REQUEST_ID.fullmatch(header):
        return header
    try:
        body = response.json()
    except Exception:
        return None
    value = body.get("requestId") if isinstance(body, dict) else None
    if isinstance(value, str) and _REQUEST_ID.fullmatch(value):
        return value
    return None


class KleinkramError(Exception):
    """\
    an error the Kleinkram server reported

    `request_id` is the ID of the failed request, if the server sent one; quote
    it when you report a problem to the operators of the server. `str()` of the
    error ends with it.
    """

    def __init__(self, *args: Any, request_id: Optional[str] = None) -> None:
        self.request_id = request_id
        super().__init__(*args)

    def raw_message(self) -> str:
        """the message without the request ID"""
        return super().__str__()

    def __str__(self) -> str:
        message = self.raw_message()
        if not self.request_id:
            return message
        if not message:
            return f"Request ID: {self.request_id}"
        return f"{message} (Request ID: {self.request_id})"


def get_request_id(exc: BaseException) -> Optional[str]:
    """\
    the request ID of a failed request: of a `KleinkramError`, of an
    `httpx.HTTPStatusError`, or of an exception either of them caused
    """
    seen = set()
    current: Optional[BaseException] = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        request_id = getattr(current, "request_id", None)
        if isinstance(request_id, str) and request_id:
            return request_id
        if isinstance(current, httpx.HTTPStatusError):
            request_id = extract_request_id(current.response)
            if request_id is not None:
                return request_id
        current = current.__cause__ or current.__context__
    return None


class ParsingError(Exception): ...


class InvalidFileQuery(Exception): ...


class InvalidMissionQuery(Exception): ...


class InvalidProjectQuery(Exception): ...


class MissionExists(KleinkramError): ...


class ProjectExists(KleinkramError): ...


class NotFound(KleinkramError):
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
        request_id: Optional[str] = None,
    ) -> None:
        self.name = name
        self.parent = parent
        self.query = query
        self.exact_match = exact_match
        self.suggestions = list(suggestions)
        self.list_command = list_command
        self.advice = advice
        super().__init__(message or self.summary, request_id=request_id)

    @property
    def summary(self) -> str:
        parts = [f"No {self.kind}"]
        if self.name:
            parts.append(self.name)
        if self.parent:
            parts.append(self.parent)
        return " ".join(parts) + "."


class NoMatchingResources(KleinkramError, ValueError):
    """the server found nothing for the project or mission names of a listing"""


class MissionNotFound(NotFound):
    kind = "mission"


class ProjectNotFound(NotFound):
    kind = "project"


class FileNotFound(NotFound):
    kind = "file"


class AccessDenied(KleinkramError): ...


class NotSupportedByServer(KleinkramError): ...


class InvalidCLIVersion(Exception): ...


class FileTypeNotSupported(Exception): ...


class FileNameNotSupported(Exception): ...


class McapSummaryUnavailable(Exception):
    """The remote file has no readable summary section, or is not an MCAP at all."""


class DatatypeNotSupported(Exception): ...


class InvalidMissionMetadata(KleinkramError): ...


class MissionValidationError(KleinkramError): ...


class ProjectValidationError(KleinkramError): ...


class NotAuthenticated(KleinkramError):
    def __init__(self, *, request_id: Optional[str] = None) -> None:
        super().__init__(LOGIN_MESSAGE, request_id=request_id)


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


class UpdateCLIVersion(KleinkramError):
    def __init__(self, *, request_id: Optional[str] = None) -> None:
        super().__init__(UPDATE_MESSAGE, request_id=request_id)


class ExecutionNotFound(NotFound):
    kind = "execution"


class ExecutionValidationError(KleinkramError): ...


class TemplateNotFound(NotFound):
    kind = "template"


class TemplateExists(KleinkramError): ...


class TemplateValidationError(KleinkramError): ...


class TemplateDeletionError(KleinkramError): ...


class TriggerValidationError(KleinkramError): ...


class TriggerNotFound(NotFound):
    kind = "trigger"


class InsufficientStorageError(KleinkramError): ...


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


class FileCopyError(KleinkramError):
    """Some copies of `copy_files` failed; the others are finished.

    `file_ids` are the ids of all copies in the order of the request, `failed`
    maps the ids of the failed ones to the reason.
    """

    def __init__(self, file_ids: Sequence[UUID], failed: Mapping[UUID, str]) -> None:
        self.file_ids = list(file_ids)
        self.failed = dict(failed)
        reasons = "\n".join(f"  {file_id}: {reason}" for file_id, reason in self.failed.items())
        super().__init__(f"{len(self.failed)} of {len(self.file_ids)} copies failed:\n{reasons}")


class FileCopyStatusUnknown(KleinkramError):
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
