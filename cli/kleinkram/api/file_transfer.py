from __future__ import annotations

import base64
import functools
import hashlib
import itertools
import logging
import os
import queue
import secrets
import threading
from concurrent.futures import Future
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import as_completed
from concurrent.futures import wait
from dataclasses import dataclass
from dataclasses import field
from enum import Enum
from pathlib import Path
from time import monotonic
from typing import Any
from typing import Callable
from typing import Collection
from typing import Dict
from typing import List
from typing import NamedTuple
from typing import Optional
from typing import Set
from typing import Tuple
from uuid import UUID

import boto3.s3.transfer
import botocore.config
import httpx
from botocore.exceptions import ClientError

from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.client import _retain_client_for_workers
from kleinkram.api.mcap_attachments import AttachmentRecord
from kleinkram.api.mcap_attachments import local_attachment_path
from kleinkram.api.mcap_attachments import local_copy_matches
from kleinkram.api.mcap_attachments import read_attachment_index
from kleinkram.api.mcap_attachments import save_attachment
from kleinkram.api.mcap_filter import filter_mcap_from_url
from kleinkram.api.mcap_filter import is_mcap
from kleinkram.api.mcap_summary import McapInfo
from kleinkram.api.mcap_summary import read_mcap_info_from_url
from kleinkram.api.range_reader import HttpRangeReader
from kleinkram.api.retry import Retrier
from kleinkram.api.retry import RetryPolicy
from kleinkram.api.retry import describe_error
from kleinkram.api.retry import is_unsent
from kleinkram.api.retry import retrying
from kleinkram.config import get_config
from kleinkram.errors import AccessDenied
from kleinkram.errors import FileTypeNotSupported
from kleinkram.errors import InsufficientStorageError
from kleinkram.errors import TransferCanceledError
from kleinkram.errors import extract_request_id
from kleinkram.errors import transfer_interrupted
from kleinkram.models import File
from kleinkram.models import FileState
from kleinkram.redact import redact_urls
from kleinkram.utils import HASH_CHUNK_SIZE
from kleinkram.utils import b64_md5
from kleinkram.utils import format_traceback

logger = logging.getLogger(__name__)

UPLOAD_CREDS = "/files/temporaryAccess"
UPLOAD_CONFIRM = "/files/upload/confirm"
UPLOAD_CANCEL = "/files/uploads"

# Parallel connections to the storage server per download, shared by all its
# files. A single TCP stream stays far below the link rate when the round trip
# is long or packets get lost, and the server side may cap each connection.
DOWNLOAD_CONNECTIONS = 8
# Each part is one Range request. Large enough that the request round trip is
# small next to the transfer, small enough to spread a 100 MB file over all
# connections.
DOWNLOAD_PART_SIZE = 1024 * 1024 * 8
# Bytes per read from a connection, and so per write to disk.
DOWNLOAD_READ_SIZE = 1024 * 1024
DOWNLOAD_URL = "/files/{}/download"
# files uploaded at once; each one sends up to `UPLOAD_CONNECTIONS_PER_FILE` parts at once
UPLOAD_WORKERS = 4
UPLOAD_CONNECTIONS_PER_FILE = 10
UPLOAD_PART_SIZE = 1024 * 1024 * 8
ATTACHMENTS_URL = "/files/{}/attachments"

# per S3 request, the first one included; rides out a network outage of several minutes
S3_MAX_ATTEMPTS = 60
S3_READ_TIMEOUT = 60 * 5  # 5 minutes

# Requests to the Kleinkram API that are safe to repeat.
API_RETRY = RetryPolicy(max_attempts=3)
# Downloads resume where they stopped.
DOWNLOAD_RETRY = RetryPolicy(max_attempts=6)


# Only unsent requests: the request reserves the file name, so a resend the
# server already handled gets 409 and is reported as "already uploaded".
UPLOAD_CREDENTIALS_RETRY = RetryPolicy(max_attempts=5, retry_on=is_unsent)


def _is_worth_restarting_upload(e: BaseException) -> bool:
    """Whether to start an upload again, with fresh credentials, after boto3 gave up.

    boto3 already retries network and server errors itself (`S3_MAX_ATTEMPTS`),
    so this sees what is left: mostly problems a new attempt with new
    credentials can fix (they expired during a very long upload, the storage
    backend restarted). That is why this lists what *not* to restart rather
    than what to restart: the local file cannot be read, which fails the same
    way every time.
    """
    return not isinstance(e, (FileNotFoundError, PermissionError, IsADirectoryError))


# Each restart sits on top of boto3's own retries, so keep the count low.
UPLOAD_RESTART_RETRY = RetryPolicy(max_attempts=3, retry_on=_is_worth_restarting_upload)

# Callback type aliases
OnFileStartCb = Callable[[Path, Optional[int]], None]  # (path, total_bytes), None while the length is unknown
OnFileProgressCb = Callable[[Path, int], None]  # (path, advance_bytes)
OnOverallProgressCb = Callable[[], None]
OnMessageCb = Callable[[str, bool], None]  # (message, is_error)


class UploadCredentials(NamedTuple):
    access_key: str
    secret_key: str
    session_token: str
    file_id: UUID
    bucket: str


@retrying(API_RETRY)
def _confirm_file_upload(client: AuthenticatedClient, file_id: UUID, file_hash: str) -> None:
    data = {
        "uuid": str(file_id),
        "md5": file_hash,
        "source": "CLI",
    }
    resp = client.post(UPLOAD_CONFIRM, json=data)
    resp.raise_for_status()


@retrying(API_RETRY)
def _cancel_file_upload(client: AuthenticatedClient, file_id: UUID, mission_id: UUID) -> None:
    data = {
        "uuids": [str(file_id)],
        "missionUuid": str(mission_id),
    }
    resp = client.delete(UPLOAD_CANCEL, json=data)
    resp.raise_for_status()
    return


FILE_EXISTS_ERROR = "File already exists"

# fields for upload credentials
ACCESS_KEY_FIELD = "accessKey"
SECRET_KEY_FIELD = "secretKey"
SESSION_TOKEN_FIELD = "sessionToken"
CREDENTIALS_FIELD = "accessCredentials"
FILE_ID_FIELD = "fileUUID"
BUCKET_FIELD = "bucket"


@retrying(UPLOAD_CREDENTIALS_RETRY)
def _get_upload_creditials(
    client: AuthenticatedClient,
    internal_filename: str,
    mission_id: UUID,
    file_size: int,
    new_version: bool = False,
) -> UploadCredentials:
    dct: Dict[str, Any] = {
        "filenames": [internal_filename],
        "missionUUID": str(mission_id),
        "source": "CLI",
        "fileSizes": [file_size],
    }
    # only sent when needed: servers without file versions reject unknown fields
    if new_version:
        dct["newVersion"] = True
    resp = client.post(UPLOAD_CREDS, json=dct)
    if resp.status_code == 409:
        raise FileExistsError()
    if resp.status_code == 507:
        raise InsufficientStorageError(
            "Insufficient storage space on the server",
            request_id=extract_request_id(resp),
        )
    resp.raise_for_status()

    data = resp.json()["data"][0]

    bucket = data[BUCKET_FIELD]
    file_id = UUID(data[FILE_ID_FIELD])

    creds = data[CREDENTIALS_FIELD]
    access_key = creds[ACCESS_KEY_FIELD]
    secret_key = creds[SECRET_KEY_FIELD]
    session_token = creds[SESSION_TOKEN_FIELD]

    return UploadCredentials(
        access_key=access_key,
        secret_key=secret_key,
        session_token=session_token,
        file_id=file_id,
        bucket=bucket,
    )


class S3Uploads:
    """boto3 clients for the uploads of one run, sharing one session and one connection pool.

    The upload credentials only allow writing one object, so every file needs a
    client of its own. They share the pool so that a file starts on the open
    connections of the files before it. boto3 sessions are not thread-safe, so
    the clients are created under a lock.
    """

    def __init__(self, *, workers: int = 1) -> None:
        self._session = boto3.session.Session()
        self._lock = threading.Lock()
        self._config = botocore.config.Config(
            retries={"total_max_attempts": S3_MAX_ATTEMPTS},
            read_timeout=S3_READ_TIMEOUT,
            max_pool_connections=workers * UPLOAD_CONNECTIONS_PER_FILE,
        )
        self._http_session: Any = None

    def client(self, endpoint: str, credentials: UploadCredentials) -> Any:
        with self._lock:
            client = self._session.client(
                "s3",
                endpoint_url=endpoint,
                aws_access_key_id=credentials.access_key,
                aws_secret_access_key=credentials.secret_key,
                aws_session_token=credentials.session_token,
                config=self._config,
            )
            # botocore has no public way to share a pool between clients
            botocore_endpoint = getattr(client, "_endpoint", None)
            if botocore_endpoint is not None and hasattr(botocore_endpoint, "http_session"):
                if self._http_session is None:
                    self._http_session = botocore_endpoint.http_session
                else:
                    botocore_endpoint.http_session = self._http_session
            return client

    def close(self) -> None:
        if self._http_session is not None:
            self._http_session.close()


UPLOAD_TRANSFER_CONFIG = boto3.s3.transfer.TransferConfig(
    multipart_chunksize=UPLOAD_PART_SIZE,
    max_concurrency=UPLOAD_CONNECTIONS_PER_FILE,
)


def _s3_upload(
    local_path: Path,
    *,
    endpoint: str,
    credentials: UploadCredentials,
    callback: Optional[Callable[[int], None]] = None,
    s3: Optional[S3Uploads] = None,
) -> None:
    if s3 is None:
        s3 = S3Uploads()
    s3.client(endpoint, credentials).upload_file(
        str(local_path),
        credentials.bucket,
        str(credentials.file_id),
        Callback=callback,
        Config=UPLOAD_TRANSFER_CONFIG,
    )


def _is_s3_out_of_space_error(e: Exception) -> bool:
    if isinstance(e, ClientError):
        response = e.response
        error = response.get("Error", {})
        code = error.get("Code", "")
        message = error.get("Message", "")
        status_code = response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)

        if status_code == 507:
            return True

        out_of_space_codes = {
            "InsufficientStorageSpace",
            "QuotaExceeded",
            "StorageLimitExceeded",
            "QuotaExceededException",
        }
        if code in out_of_space_codes:
            return True

        message_lower = message.lower()
        if "insufficient storage" in message_lower or "out of space" in message_lower or "no space left" in message_lower:
            return True

    e_str = str(e).lower()
    if (
        "insufficient storage" in e_str
        or "out of space" in e_str
        or "no space left" in e_str
        or "507 insufficient storage" in e_str
    ):
        return True

    return False


# How far the hash reader may read ahead of the bytes boto3 has sent, so the
# pages it leaves in the cache are still there when boto3 reads them.
HASH_LEAD = 1024 * 1024 * 256


class _BackgroundHash:
    """The base64 MD5 of a file, read by a thread of its own while boto3 uploads it.

    boto3 reads the parts concurrently, out of order, and again when it retries
    one, so the hash cannot be taken from the bytes it sends. This reader stays
    up to `lead` bytes ahead of the upload (`sent`) and leaves the file in the
    page cache for it; `unbound` lets it finish at full speed.
    """

    def __init__(
        self,
        path: Path,
        cancel_event: Optional[threading.Event],
        *,
        lead: int = HASH_LEAD,
    ) -> None:
        self._path = path
        self._cancel_event = cancel_event
        self._lead = lead
        self._sent = 0
        self.hashed = 0
        self._bound = True
        self._progress = threading.Condition()
        self._stop = threading.Event()
        self._done = threading.Event()
        self._hash: Optional[str] = None
        self._hashed_version: Optional[Tuple[int, int, int, int]] = None
        self._error: Optional[BaseException] = None
        threading.Thread(target=self._run, name=f"md5 {path.name}", daemon=True).start()

    def _stopped(self) -> bool:
        return self._stop.is_set() or (self._cancel_event is not None and self._cancel_event.is_set())

    def _wait_for_upload(self, hashed: int) -> None:
        with self._progress:
            while self._bound and hashed >= self._sent + self._lead and not self._stopped():
                # with a timeout, since the shared cancel event cannot notify this condition
                self._progress.wait(timeout=0.1)

    def _run(self) -> None:
        try:
            md5 = hashlib.md5()
            with open(self._path, "rb") as f:
                self._hashed_version = _file_version(os.fstat(f.fileno()))
                while True:
                    self._wait_for_upload(self.hashed)
                    if self._stopped():
                        raise TransferCanceledError("Transfer canceled by user")
                    chunk = f.read(HASH_CHUNK_SIZE)
                    if not chunk:
                        break
                    md5.update(chunk)
                    self.hashed += len(chunk)
            self._hash = base64.b64encode(md5.digest()).decode("utf-8")
        except BaseException as e:
            self._error = e
        finally:
            self._done.set()

    def sent(self, n_bytes: int) -> None:
        with self._progress:
            self._sent += n_bytes
            self._progress.notify()

    def unbound(self) -> None:
        with self._progress:
            self._bound = False
            self._progress.notify()

    def result(self) -> str:
        """Waits for the hash; raises `TransferCanceledError` on cancel, or what reading the file raised."""
        self.unbound()
        self._done.wait()
        if self._error is not None:
            raise self._error
        assert self._hash is not None
        return self._hash

    def stop(self) -> None:
        self._stop.set()
        self.unbound()

    def file_changed(self) -> bool:
        """Whether the file is no longer the one that was hashed; call after `result`."""
        try:
            return _file_version(os.stat(self._path)) != self._hashed_version
        except OSError:
            # e.g. removed, or its directory no longer readable
            return True


def _file_version(stat: os.stat_result) -> Tuple[int, int, int, int]:
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns


class UploadState(Enum):
    UPLOADED = 1
    EXISTS = 2
    CANCELED = 3


def upload_file(
    client: AuthenticatedClient,
    *,
    mission_id: UUID,
    filename: str,
    path: Path,
    s3_endpoint: Optional[str] = None,
    new_version: bool = False,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    cancel_event: Optional[threading.Event] = None,
    s3: Optional[S3Uploads] = None,
) -> Tuple[UploadState, int]:
    """
    returns UploadState and bytes uploaded (0 if not uploaded)
    Starts again with fresh credentials when boto3 gives up (`UPLOAD_RESTART_RETRY`).

    if `new_version` is set, a file that already exists is uploaded as a new
    version of it instead of being skipped
    """
    if s3_endpoint is None:
        s3_endpoint = get_config().endpoint.s3

    total_size = path.stat().st_size

    retrier = Retrier(UPLOAD_RESTART_RETRY, cancel_event=cancel_event, name=f"upload of {path.name}")
    # Started before the credentials are requested, so the hash gets a head start;
    # it is stopped at once if the file turns out to exist already.
    file_hash = _BackgroundHash(path, cancel_event, lead=HASH_LEAD)
    try:
        while True:
            if cancel_event is not None and cancel_event.is_set():
                return UploadState.CANCELED, 0

            if on_file_start_cb is not None:
                on_file_start_cb(path, total_size)

            # get per file upload credentials
            try:
                creds = _get_upload_creditials(
                    client,
                    internal_filename=filename,
                    mission_id=mission_id,
                    file_size=total_size,
                    new_version=new_version,
                )
            except FileExistsError:
                return UploadState.EXISTS, 0

            def boto3_cb(bytes_amount):
                if cancel_event is not None and cancel_event.is_set():
                    raise TransferCanceledError("Transfer canceled by user")
                file_hash.sent(bytes_amount)
                if on_file_progress_cb is not None:
                    on_file_progress_cb(path, bytes_amount)

            try:
                _s3_upload(
                    path,
                    endpoint=s3_endpoint,
                    credentials=creds,
                    callback=boto3_cb,
                    s3=s3,
                )
            except Exception as e:
                # Check cancellation first — TransferCanceledError or any other
                # exception raised while cancel_event is set means user-requested abort.
                if cancel_event is not None and cancel_event.is_set():
                    logger.info(f"Upload canceled for {path}")
                    try:
                        _cancel_file_upload(client, creds.file_id, mission_id)
                    except Exception as cancel_e:
                        logger.warning(f"Failed to cancel server-side upload for {creds.file_id}: {cancel_e}")
                    return UploadState.CANCELED, 0

                if _is_s3_out_of_space_error(e):
                    logger.error("Upload failed: S3 storage is out of space.")
                    try:
                        _cancel_file_upload(client, creds.file_id, mission_id)
                    except Exception as cancel_e:
                        logger.error(f"Failed to cancel upload for {creds.file_id}: {cancel_e}")
                    raise InsufficientStorageError("Insufficient storage space on the server") from e

                logger.error(format_traceback(e))
                try:
                    _cancel_file_upload(client, creds.file_id, mission_id)
                except Exception as cancel_e:
                    logger.error(f"Failed to cancel upload for {creds.file_id}: {cancel_e}")
                    raise RuntimeError(f"Upload failed and cancellation failed for {creds.file_id}: {cancel_e}") from e

                if not retrier.record_failure(e):
                    logger.error(f"Giving up on upload of {path} after {retrier.attempt} attempt(s)")
                    raise
                try:
                    retrier.wait(e)
                except TransferCanceledError:
                    return UploadState.CANCELED, 0
                continue

            else:
                try:
                    if cancel_event is not None and cancel_event.is_set():
                        raise TransferCanceledError("Transfer canceled by user")
                    md5 = file_hash.result()
                except TransferCanceledError:
                    # The bytes are in S3 but unconfirmed; drop them like any other cancel.
                    logger.info(f"Upload canceled for {path} before it was confirmed")
                    try:
                        _cancel_file_upload(client, creds.file_id, mission_id)
                    except Exception as cancel_e:
                        logger.warning(f"Failed to cancel server-side upload for {creds.file_id}: {cancel_e}")
                    return UploadState.CANCELED, 0
                if file_hash.file_changed():
                    # S3 may hold bytes the hash does not describe
                    try:
                        _cancel_file_upload(client, creds.file_id, mission_id)
                    except Exception as cancel_e:
                        logger.warning(f"Failed to cancel server-side upload for {creds.file_id}: {cancel_e}")
                    raise RuntimeError(f"{path} changed while it was uploaded")
                _confirm_file_upload(client, creds.file_id, md5)
                return UploadState.UPLOADED, total_size
    finally:
        file_hash.stop()


def _get_file_download(client: AuthenticatedClient, id: UUID, version_id: Optional[str] = None) -> str:
    """\
    get the download url for a file by file id, of its active version unless `version_id` names another
    """
    params: Dict[str, Any] = {"expires": True, "preview_only": False}
    if version_id is not None:
        params["versionUuid"] = version_id
    resp = client.get(DOWNLOAD_URL.format(id), params=params)

    if 400 <= resp.status_code < 500:
        raise AccessDenied(
            f"Failed to download file: {resp.json()['message']} Status Code: {resp.status_code}",
            request_id=extract_request_id(resp),
        )

    resp.raise_for_status()

    url: str = resp.json()["url"]
    return url


def _download_error(e: Exception) -> Exception:
    """The exception to raise once a download error is final."""
    if DOWNLOAD_RETRY.retry_on(e):
        # Worth retrying, so the only reason to stop is that the attempts ran out.
        return RuntimeError(f"Download failed after {DOWNLOAD_RETRY.max_attempts} attempts: {describe_error(e)}")
    if not isinstance(e, httpx.HTTPStatusError):
        return e
    message = f"Download failed: {describe_error(e)}"
    if e.response.status_code in (401, 403):
        return AccessDenied(f"{message} (the download link may have expired or access was revoked)")
    return RuntimeError(message)


def _storage_client(connections: int) -> httpx.Client:
    return httpx.Client(
        # No pool timeout: more threads than connections share this client (MCAP
        # slices of several files), and each waits until a connection is free.
        timeout=httpx.Timeout(S3_READ_TIMEOUT, pool=None),
        limits=httpx.Limits(max_connections=connections, max_keepalive_connections=connections),
        follow_redirects=True,
    )


class _PartScheduler:
    """One thread per storage connection, shared by all files of a download.

    Parts are queued by the file they belong to, so the file that started first
    gets every connection it can use: files complete one after another, and an
    interrupted download leaves finished files behind.
    """

    _STOP = (float("inf"), float("inf"))

    def __init__(self, workers: int) -> None:
        self._queue: queue.PriorityQueue = queue.PriorityQueue()
        self._seq = itertools.count()
        self._lock = threading.Lock()
        self._closed = False
        self._threads = [
            threading.Thread(target=self._run, name=f"kleinkram-download-{i}", daemon=True) for i in range(workers)
        ]
        for thread in self._threads:
            thread.start()

    def submit(self, priority: Tuple[int, int], fn: Callable[..., None], *args: Any) -> Future[None]:
        """Queue `fn(*args)`; raise `TransferCanceledError` once the scheduler is shut down."""
        future: Future[None] = Future()
        with self._lock:
            if self._closed:
                # No thread is left to run it, and its caller would wait forever.
                raise TransferCanceledError("Download connections are closed")
            self._queue.put((priority, next(self._seq), future, fn, args))
        return future

    def _run(self) -> None:
        while True:
            priority, _, future, fn, args = self._queue.get()
            if priority == self._STOP:
                return
            if not future.set_running_or_notify_cancel():
                continue
            try:
                future.set_result(fn(*args))
            except BaseException as e:
                future.set_exception(e)

    def shutdown(self, wait: bool = True) -> None:
        """Stop the threads once the queued parts are done; canceled parts are skipped."""
        with self._lock:
            if not self._closed:
                self._closed = True
                for _ in self._threads:
                    self._queue.put((self._STOP, next(self._seq), None, None, None))
        if wait:
            self.join()

    def join(self) -> None:
        for thread in self._threads:
            thread.join()


class DownloadConnections:
    """The connections to the storage server that downloads share.

    `connections` bounds the open connections and the threads that use them,
    however many files are downloaded at once.
    """

    def __init__(self, connections: int = DOWNLOAD_CONNECTIONS) -> None:
        if connections < 1:
            raise ValueError("connections must be at least 1")
        self.connections = connections
        self.client = _storage_client(connections)
        self.scheduler = _PartScheduler(connections)
        self._files = itertools.count()

    def next_file(self) -> int:
        return next(self._files)

    def close(self) -> None:
        """Release the connections once the queued parts are done."""
        self.scheduler.shutdown(wait=True)
        self.client.close()

    def close_after(self, users: ThreadPoolExecutor) -> None:
        """Release the connections in the background, once the threads of `users` have ended.

        Those threads also use the client directly (MCAP slices), so it stays
        open until they are done.
        """

        def close() -> None:
            users.shutdown(wait=True)
            self.close()

        threading.Thread(target=close, name="kleinkram-download-close", daemon=True).start()

    def __enter__(self) -> DownloadConnections:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


class _PartFile:
    """The temporary file a download is written to, next to its target.

    Its name is fresh and created exclusively, and the parts write through its
    descriptor, so a name another user can predict or swap is never opened.
    """

    def __init__(self, target: Path, size: int) -> None:
        # O_EXCL also refuses an existing symlink; the mode is what `open` would
        # give the file, so the finished download needs no chmod.
        flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
        while True:
            self.path = target.with_name(f".{target.name}.{secrets.token_hex(4)}.part")
            try:
                fd = os.open(self.path, flags, 0o666)
                break
            except FileExistsError:
                continue
        self._fd: Optional[int] = fd
        # Platforms without pwrite/pread share the file offset between threads.
        self._lock = threading.Lock()
        try:
            os.ftruncate(fd, size)
        except BaseException:
            self.discard()
            raise

    def write_at(self, data: bytes, offset: int) -> None:
        view = memoryview(data)
        while view:
            n = self._pwrite(view, offset)
            view = view[n:]
            offset += n

    def read_at(self, n: int, offset: int) -> bytes:
        assert self._fd is not None
        if hasattr(os, "pread"):
            return os.pread(self._fd, n, offset)
        with self._lock:
            os.lseek(self._fd, offset, os.SEEK_SET)
            return os.read(self._fd, n)

    def size(self) -> int:
        assert self._fd is not None
        return os.fstat(self._fd).st_size

    def truncate(self) -> None:
        assert self._fd is not None
        os.ftruncate(self._fd, 0)

    def _pwrite(self, view: memoryview, offset: int) -> int:
        assert self._fd is not None
        if hasattr(os, "pwrite"):
            return os.pwrite(self._fd, view, offset)
        with self._lock:
            os.lseek(self._fd, offset, os.SEEK_SET)
            return os.write(self._fd, view)

    def close(self) -> None:
        if self._fd is not None:
            os.close(self._fd)
            self._fd = None

    def move_to(self, target: Path) -> None:
        # Closed first: Windows cannot rename an open file.
        self.close()
        os.replace(self.path, target)

    def unlink_early(self) -> None:
        """Remove the name while parts may still write, so even a forced exit leaves nothing behind.

        POSIX keeps an open file alive without a name; Windows refuses, and
        `discard` removes it there once the parts have ended.
        """
        try:
            self.path.unlink(missing_ok=True)
        except OSError:
            pass

    def discard(self) -> None:
        self.close()
        try:
            self.path.unlink(missing_ok=True)
        except OSError as e:
            logger.error(f"Could not remove partial file {self.path}: {e}")


def _content_length(response: httpx.Response) -> Optional[int]:
    value = response.headers.get("Content-Length", "")
    return int(value) if value.isdigit() else None


def _check_range_response(response: httpx.Response, start: int, end: int, size: int) -> None:
    if response.status_code == 206:
        # Content-Range is "bytes <first>-<last>/<size>"; a different size means
        # the object is not the one the file record describes.
        content_range = response.headers.get("Content-Range", "")
        total = content_range.rpartition("/")[2]
        if not content_range.startswith(f"bytes {start}-") or total not in (
            str(size),
            "*",
        ):
            raise RuntimeError(f"Expected bytes {start}-{end - 1} of {size}, got Content-Range {content_range!r}")
        return
    if response.status_code == 200 and start == 0 and end == size and _content_length(response) in (None, size):
        # A server that ignores Range sends the whole object, which is what was asked for.
        return
    response.raise_for_status()
    raise RuntimeError(f"Expected 206 Partial Content, got {response.status_code}")


class _DownloadUrl:
    """A presigned download URL, requested again once the storage server refuses it.

    A file queued behind large downloads may start after its URL has expired.
    """

    def __init__(self, url: str, renew: Optional[Callable[[], str]]) -> None:
        self.value = url
        self._renew = renew
        self._lock = threading.Lock()

    def renew(self, refused: str) -> bool:
        """Replace `refused` unless another part did so already; False if it cannot be renewed."""
        if self._renew is None:
            return False
        with self._lock:
            if self.value == refused:
                self.value = self._renew()
        return True


def _download_part(
    client: httpx.Client,
    url: _DownloadUrl,
    *,
    out: _PartFile,
    start: int,
    end: Optional[int],
    size: int,
    name: str,
    on_progress: Callable[[int], None],
    stop: Callable[[], bool],
    wake: threading.Event,
    on_size: Optional[Callable[[Optional[int]], None]] = None,
) -> None:
    """Write bytes `start` to `end` of the object into `out` at the same offset.

    An open end requests the whole object, including a genuinely empty one.
    A retry resumes the part when the length is known. `wake` ends
    the wait before a retry; it is set when the download stops.
    """
    retrier = Retrier(DOWNLOAD_RETRY, cancel_event=wake, name=f"download of {name}")
    renewed = False
    offset = start
    while end is None or offset < end:
        # Checked before every request too: a retry that waited out its backoff
        # must not start over once another part has failed.
        if stop():
            raise TransferCanceledError("Transfer canceled by user")
        current_url = url.value
        try:
            headers = {"Accept-Encoding": "identity"}
            if end is not None:
                headers["Range"] = f"bytes={offset}-{end - 1}"
            with client.stream("GET", current_url, headers=headers) as response:
                if end is not None:
                    _check_range_response(response, offset, end, size)
                else:
                    response.raise_for_status()
                    if response.status_code != 200:
                        raise RuntimeError(f"Expected the whole object, got HTTP {response.status_code}")
                    end = _content_length(response)
                    size = end or 0
                    if on_size is not None:
                        on_size(end)
                for chunk in response.iter_raw(DOWNLOAD_READ_SIZE):
                    if stop():
                        raise TransferCanceledError("Transfer canceled by user")
                    if end is not None and offset + len(chunk) > end:
                        raise RuntimeError(f"Server sent more than the requested {end - start} bytes")
                    out.write_at(chunk, offset)
                    offset += len(chunk)
                    if end is not None:
                        retrier.reset()  # a retry can resume from this offset
                    on_progress(len(chunk))
            if end is not None and offset < end:
                raise httpx.ReadError(f"Connection closed after {offset - start} of {end - start} bytes")
            return
        except TransferCanceledError:
            raise
        except Exception as e:
            if not renewed and _is_status(e, 403) and url.renew(current_url):
                renewed = True
                continue
            if not retrier.record_failure(e):
                raise _download_error(e) from e
            if end is None and offset:
                # Without a length, retry the entire stream from byte zero.
                out.truncate()
                offset = 0
            retrier.wait(e)


def _is_status(e: Exception, status: int) -> bool:
    return isinstance(e, httpx.HTTPStatusError) and e.response.status_code == status


def _hash_range(f: _PartFile, start: int, end: int, md5: Any, stop: Callable[[], bool]) -> None:
    offset = start
    while offset < end:
        if stop():
            raise TransferCanceledError("Transfer canceled by user")
        data = f.read_at(min(HASH_CHUNK_SIZE, end - offset), offset)
        if not data:
            raise RuntimeError(f"Downloaded file ended {end - offset} bytes early")
        md5.update(data)
        offset += len(data)


def _url_download(
    url: str,
    *,
    path: Path,
    size: int,
    overwrite: bool = False,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    cancel_event: Optional[threading.Event] = None,
    connections: Optional[DownloadConnections] = None,
    renew_url: Optional[Callable[[], str]] = None,
    accept: Optional[Callable[[str], bool]] = None,
) -> str:
    """Download `url` to `path` in parts over parallel connections; return its base64 MD5.

    `renew_url` fetches a new URL when the storage server refuses the current
    one. When supplied, `accept(md5)` must pass before creating or replacing
    the target.

    The parts go into a temporary `.<name>.<random>.part` next to `path`, each
    at its own offset, which replaces `path` once complete, so `path` never
    holds a partial download. The hash is computed while the download runs, over
    each part in order as soon as it and all parts before it have arrived; they
    are still in the page cache by then.
    """
    if path.exists() and not overwrite:
        raise FileExistsError(f"file already exists: {path}")

    def on_size(total: Optional[int]) -> None:
        if on_file_start_cb is not None:
            on_file_start_cb(path, total)

    if size:
        on_size(size)

    def on_progress(n: int) -> None:
        if on_file_progress_cb is not None:
            on_file_progress_cb(path, n)

    abort = threading.Event()

    def stop() -> bool:
        return abort.is_set() or (cancel_event is not None and cancel_event.is_set())

    out = _PartFile(path, size)
    own_connections = connections is None
    futures: List[Future[None]] = []
    # A part that failed for good dooms the file: stop the other parts now,
    # not only once the hash below reaches the failed one.
    failures: List[BaseException] = []

    def on_part_done(future: Future[None]) -> None:
        error = None if future.cancelled() else future.exception()
        if error is not None and not isinstance(error, TransferCanceledError):
            failures.append(error)
            abort.set()

    complete = False
    try:
        if connections is None:
            connections = DownloadConnections()
        download_url = _DownloadUrl(url, renew_url)
        parts: List[Tuple[int, Optional[int]]] = [
            (start, min(start + DOWNLOAD_PART_SIZE, size)) for start in range(0, size, DOWNLOAD_PART_SIZE)
        ]
        # A zero in the file record can mean the object size is stale.
        if size == 0:
            parts = [(0, None)]
        file_priority = connections.next_file()
        for i, (start, end) in enumerate(parts):
            future = connections.scheduler.submit(
                (file_priority, i),
                functools.partial(
                    _download_part,
                    connections.client,
                    download_url,
                    out=out,
                    start=start,
                    end=end,
                    size=size,
                    name=path.name,
                    on_progress=on_progress,
                    on_size=on_size,
                    stop=stop,
                    wake=abort,
                ),
            )
            future.add_done_callback(on_part_done)
            futures.append(future)
        md5 = hashlib.md5()
        try:
            for (start, end), future in zip(parts, futures):
                _wait_for_part(future, cancel_event)
                _hash_range(out, start, end if end is not None else out.size(), md5, stop)
            if stop():
                raise TransferCanceledError("Transfer canceled by user")
        except TransferCanceledError:
            if failures:
                # The part the hash waited for was stopped because another one failed.
                raise failures[0] from None
            raise
        digest = base64.b64encode(md5.digest()).decode("utf-8")
        if accept is None or accept(digest):
            out.move_to(path)
            complete = True
        return digest
    finally:
        _end_parts(futures, abort, out, complete, connections if own_connections else None)


def _wait_for_part(future: Future[None], cancel_event: Optional[threading.Event]) -> None:
    """Wait for a part, or stop waiting on Ctrl+C."""
    # `wait` keeps a slow part apart from a part that failed with TimeoutError.
    while not wait([future], timeout=0.2).done:
        if cancel_event is not None and cancel_event.is_set():
            # The part may still be queued behind other files; do not wait for it.
            raise TransferCanceledError("Transfer canceled by user")
    future.result()


def _end_parts(
    futures: List[Future[None]],
    abort: threading.Event,
    out: _PartFile,
    complete: bool,
    own_connections: Optional[DownloadConnections],
) -> None:
    """Stop the parts of a download, then remove its temporary file unless it is `complete`."""
    if not complete:
        abort.set()
        out.unlink_early()
    running = [future for future in futures if not future.cancel()]

    def release() -> None:
        wait(running)
        if not complete:
            out.discard()
        if own_connections is not None:
            own_connections.close()

    try:
        # The parts still write to the file; it is closed and removed after them.
        wait(running)
    except BaseException:
        # A second Ctrl+C: leave the rest to a thread so the caller can exit.
        threading.Thread(target=release, name="kleinkram-download-cleanup", daemon=True).start()
        raise
    release()


@dataclass(frozen=True)
class McapSlice:
    """A request for part of an MCAP file rather than the whole of it.

    Only `.mcap` can be sliced: it carries an index that maps topics and log
    times onto byte ranges, so the client can fetch just the chunks it needs.
    """

    topics: Optional[Tuple[str, ...]] = None
    start_time: Optional[int] = None
    end_time: Optional[int] = None

    def __post_init__(self) -> None:
        if self.start_time is not None and self.end_time is not None and self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")

    def __bool__(self) -> bool:
        return bool(self.topics or self.start_time is not None or self.end_time is not None)


class DownloadState(Enum):
    DOWNLOADED_OK = 1
    SKIPPED_OK = 2
    DOWNLOADED_INVALID_HASH = 3
    SKIPPED_INVALID_HASH = 4
    SKIPPED_INVALID_REMOTE_STATE = 5
    SKIPPED_FILE_SIZE_MISMATCH = 6
    SKIPPED_CORRUPTED = 7
    DOWNLOADED_CORRUPTED = 8
    SKIPPED_CORRUPTED_LOCAL_OK = 9
    OVERWRITTEN_OK = 10
    OVERWRITTEN_CORRUPTED = 11
    DOWNLOADED_PARTIAL = 12
    SKIPPED_NOT_SLICEABLE = 13
    SKIPPED_SLICE_EXISTS = 14
    CANCELED = 15
    # same size as the remote file, which has no hash to compare the content with
    SKIPPED_UNVERIFIED = 16
    SKIPPED_CORRUPTED_LOCAL_UNVERIFIED = 17


def download_file(
    client: AuthenticatedClient,
    *,
    file: File,
    path: Path,
    overwrite: bool = False,
    allow_corrupt_files: bool = False,
    create_parents: bool = False,
    mcap_slice: Optional[McapSlice] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    cancel_event: Optional[threading.Event] = None,
    connections: Optional[DownloadConnections] = None,
) -> Tuple[DownloadState, int]:
    """\
    Returns DownloadState and the number of bytes downloaded successfully.

    Pass `connections` to share connections with other downloads running at the same time.
    """
    if cancel_event is not None and cancel_event.is_set():
        return DownloadState.CANCELED, 0

    is_corrupted = file.state == FileState.CORRUPTED

    if mcap_slice and not is_mcap(path):
        # Only MCAP carries the index this needs; anything else would have to be
        # downloaded whole and filtered locally, which defeats the purpose.
        return DownloadState.SKIPPED_NOT_SLICEABLE, 0

    if file.state not in (FileState.OK, FileState.CORRUPTED):
        return DownloadState.SKIPPED_INVALID_REMOTE_STATE, 0

    if is_corrupted and not allow_corrupt_files:
        return DownloadState.SKIPPED_CORRUPTED, 0

    if mcap_slice:
        # A slice never matches the remote hash, so an existing file cannot be
        # checked the way a full download is. It may even be the full recording;
        # replacing it with a slice needs to be asked for.
        if path.exists() and not overwrite:
            return DownloadState.SKIPPED_SLICE_EXISTS, 0
        return _download_mcap_slice(
            client,
            file=file,
            path=path,
            mcap_slice=mcap_slice,
            create_parents=create_parents,
            on_file_start_cb=on_file_start_cb,
            on_file_progress_cb=on_file_progress_cb,
            cancel_event=cancel_event,
            connections=connections,
        )

    was_overwritten = False
    if path.exists():
        # A matching hash can confirm a previous download even when the recorded size is stale.
        if file.size == path.stat().st_size or (file.size == 0 and file.hash is not None):
            if file.hash is None:
                if not overwrite:
                    if is_corrupted:
                        return DownloadState.SKIPPED_CORRUPTED_LOCAL_UNVERIFIED, 0
                    return DownloadState.SKIPPED_UNVERIFIED, 0
                was_overwritten = True
            else:
                try:
                    local_hash = b64_md5(path, cancel_event=cancel_event)
                except TransferCanceledError:
                    return DownloadState.CANCELED, 0
                if local_hash == file.hash:
                    if is_corrupted:
                        return DownloadState.SKIPPED_CORRUPTED_LOCAL_OK, 0
                    return DownloadState.SKIPPED_OK, 0
                if not overwrite:
                    return DownloadState.SKIPPED_INVALID_HASH, 0
                was_overwritten = True

        elif not overwrite and file.size is not None:
            return DownloadState.SKIPPED_FILE_SIZE_MISMATCH, 0

        elif overwrite:
            was_overwritten = True

    # request a download url
    download_url = _get_file_download(client, file.id)

    if cancel_event is not None and cancel_event.is_set():
        return DownloadState.CANCELED, 0

    # create parent directories
    if create_parents:
        path.parent.mkdir(parents=True, exist_ok=True)

    try:
        observed_hash = _url_download(
            download_url,
            path=path,
            size=file.size,
            overwrite=overwrite,
            on_file_start_cb=on_file_start_cb,
            on_file_progress_cb=on_file_progress_cb,
            cancel_event=cancel_event,
            connections=connections,
            renew_url=lambda: _get_file_download(client, file.id),
            accept=lambda observed: file.hash is None or observed == file.hash,
        )
    except Exception as e:
        if cancel_event is not None and cancel_event.is_set():
            logger.info(f"Download canceled for {path}")
            return DownloadState.CANCELED, 0
        logger.error(f"Error during download of {path}: {describe_error(e)}")
        raise

    if file.hash is not None and observed_hash != file.hash:
        logger.warning(f"HASH MISMATCH: {path} expected={file.hash} observed={observed_hash}")
        # Download completed but hash failed; a file it would have overwritten is kept.
        return (
            DownloadState.DOWNLOADED_INVALID_HASH,
            0,
        )  # 0 bytes considered successful transfer
    downloaded_size = file.size or path.stat().st_size
    if is_corrupted:
        return (
            DownloadState.OVERWRITTEN_CORRUPTED if was_overwritten else DownloadState.DOWNLOADED_CORRUPTED
        ), downloaded_size
    return (DownloadState.OVERWRITTEN_OK if was_overwritten else DownloadState.DOWNLOADED_OK), downloaded_size


@dataclass
class UploadResult:
    uploaded: int = 0
    skipped: int = 0
    failed: int = 0
    canceled: int = 0
    total_bytes: int = 0
    elapsed_seconds: float = 0.0
    # local files the server refused because their name is taken in the mission
    existing: List[Path] = field(default_factory=list)
    # of `existing`: the content differs from the file in the mission, so the
    # local file was NOT uploaded (filled in by `kleinkram.core.upload`)
    conflicts: List[Path] = field(default_factory=list)
    # of `existing`: the content could not be compared, because the file in the
    # mission is not in state OK yet or the mission's files could not be read
    # (filled in by `kleinkram.core.upload`)
    unchecked: List[Path] = field(default_factory=list)


# download outcomes where the requested file did NOT end up as asked; `klein
# download` exits with 1 if any file ends in one of them (failures count too)
DOWNLOAD_STATES_NOT_DONE = frozenset(
    {
        DownloadState.DOWNLOADED_INVALID_HASH,
        DownloadState.SKIPPED_INVALID_HASH,
        DownloadState.SKIPPED_FILE_SIZE_MISMATCH,
        DownloadState.SKIPPED_INVALID_REMOTE_STATE,
        DownloadState.SKIPPED_CORRUPTED,
        DownloadState.SKIPPED_SLICE_EXISTS,
    }
)


@dataclass
class DownloadResult:
    state_counts: Dict[DownloadState, int] = field(default_factory=dict)
    failed: int = 0
    total_bytes: int = 0
    elapsed_seconds: float = 0.0
    # Attachments of `.mcap` files, when they were asked for.
    attachments_saved: int = 0
    attachments_present: int = 0
    # Failed, or not written because a different local file was in the way.
    attachments_not_done: int = 0


def _download_state_message(state: DownloadState, path: Path, file: File) -> Optional[Tuple[str, bool]]:
    """Returns (message, is_error) for a download state, or None if no message."""
    messages: Dict[DownloadState, Tuple[str, bool]] = {
        DownloadState.DOWNLOADED_OK: (f"downloaded {path}", False),
        DownloadState.DOWNLOADED_CORRUPTED: (
            f"downloaded {path} (remote state is CORRUPTED; treat as potentially harmful)",
            True,
        ),
        DownloadState.OVERWRITTEN_OK: (f"overwritten {path}", False),
        DownloadState.OVERWRITTEN_CORRUPTED: (
            f"overwritten {path} (remote state is CORRUPTED; treat as potentially harmful)",
            True,
        ),
        DownloadState.DOWNLOADED_INVALID_HASH: (
            f"discarded download of {path} after failed hash check",
            True,
        ),
        DownloadState.SKIPPED_OK: (
            f"skipped {path} already downloaded (hash ok)",
            False,
        ),
        DownloadState.SKIPPED_INVALID_HASH: (
            f"skipped {path}, exists with hash mismatch (use --overwrite?)",
            True,
        ),
        DownloadState.SKIPPED_FILE_SIZE_MISMATCH: (
            f"skipped {path}, exists with file size mismatch (use --overwrite?)",
            True,
        ),
        DownloadState.SKIPPED_INVALID_REMOTE_STATE: (
            f"skipped {path}, remote file has invalid state ({file.state.value})"
            + (f": {file.state_comment}" if file.state_comment else ""),
            True,
        ),
        DownloadState.DOWNLOADED_PARTIAL: (
            f"downloaded a filtered slice of {path}",
            False,
        ),
        DownloadState.SKIPPED_NOT_SLICEABLE: (
            f"skipped {path}, only .mcap files can be downloaded partially",
            False,
        ),
        DownloadState.SKIPPED_SLICE_EXISTS: (
            f"skipped {path}, already exists (use --overwrite to replace it with the slice)",
            True,
        ),
        DownloadState.SKIPPED_CORRUPTED: (
            f"skipped {path}, remote file is CORRUPTED"
            + (f": {file.state_comment}" if file.state_comment else "")
            + " (use --allow-corrupt to override)",
            True,
        ),
        DownloadState.SKIPPED_CORRUPTED_LOCAL_OK: (
            f"skipped {path}, already present locally (hash ok) but remote file is CORRUPTED; treat as potentially harmful",
            True,
        ),
        DownloadState.SKIPPED_UNVERIFIED: (
            f"skipped {path}, already present with the same size; the remote file has no hash to compare the content "
            "with (use --overwrite to download it again)",
            False,
        ),
        DownloadState.SKIPPED_CORRUPTED_LOCAL_UNVERIFIED: (
            f"skipped {path}, already present with the same size but remote file is CORRUPTED and has no hash to "
            "compare the content with; treat as potentially harmful",
            True,
        ),
        DownloadState.CANCELED: (f"canceled {path} download", False),
    }
    return messages.get(state)


def _resolve_upload_future(
    future: Future[Tuple[UploadState, int]],
    path: Path,
    result: UploadResult,
    cancel_event: threading.Event,
    recorded: Set[Future],
    executor: Optional[ThreadPoolExecutor] = None,
    on_message_cb: Optional[OnMessageCb] = None,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    is_cleanup: bool = False,
) -> None:
    """Resolves an upload future, updates telemetry, and triggers callbacks.

    The future goes into `recorded` as soon as it is counted, before any
    callback runs, so a Ctrl+C inside a callback does not count it twice.
    """
    if future.cancelled():
        result.canceled += 1
        recorded.add(future)
        if on_overall_progress_cb is not None:
            on_overall_progress_cb()
        return

    try:
        state, size_bytes = future.result()
    except InsufficientStorageError as e:
        if on_message_cb is not None:
            on_message_cb("Upload failed: Insufficient storage space on the server", True)
        cancel_event.set()
        if executor is not None:
            executor.shutdown(wait=False, cancel_futures=True)
        if not is_cleanup:
            raise e
        return
    except Exception as e:
        result.failed += 1
        recorded.add(future)
        logger.error(format_traceback(e))
        if on_message_cb is not None:
            on_message_cb(f"Error uploading {path}: {redact_urls(str(e))}", True)
        if on_overall_progress_cb is not None:
            on_overall_progress_cb()
        return

    result.total_bytes += size_bytes
    if state == UploadState.UPLOADED:
        result.uploaded += 1
        message = f"uploaded {path}"
    elif state == UploadState.EXISTS:
        result.skipped += 1
        result.existing.append(path)
        message = f"skipped {path} (already uploaded)"
    else:
        result.canceled += 1
        message = f"canceled {path} upload"
    recorded.add(future)

    if on_message_cb is not None:
        on_message_cb(message, False)

    if on_overall_progress_cb is not None:
        on_overall_progress_cb()


def _wait_for_canceled_workers(futures: Collection[Future]) -> None:
    """After Ctrl+C, wait until the running workers have seen the cancel event.

    They stop at their next chunk or callback, cancel unconfirmed uploads and
    remove partial downloads, so their final state is known before the summary
    is built. A second Ctrl+C stops waiting.
    """
    # Futures that `shutdown(cancel_futures=True)` canceled never count as
    # done for `wait()` on older Pythons, so only wait for the running ones.
    running = [f for f in futures if not f.cancelled()]
    try:
        wait(running)
    except KeyboardInterrupt:
        logger.info("Interrupted again, not waiting for running transfers")


def _close_when_workers_exit(s3: S3Uploads, futures: Dict[Future, Path]) -> None:
    """Close the pool once no worker uses it.

    After a second Ctrl+C some workers may still be running, so the last of
    them closes it.
    """
    running = [f for f in futures if not f.done()]
    if not running:
        s3.close()
        return
    lock = threading.Lock()
    left = [len(running)]

    def on_done(_: Future) -> None:
        with lock:
            left[0] -= 1
            last = left[0] == 0
        if last:
            s3.close()

    for future in running:
        future.add_done_callback(on_done)


def upload_files(
    client: AuthenticatedClient,
    files: Dict[str, Path],
    mission_id: UUID,
    *,
    n_workers: int = UPLOAD_WORKERS,
    new_versions: Collection[str] = (),
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
) -> UploadResult:
    start = monotonic()
    futures: Dict[Future[Tuple[UploadState, int]], Path] = {}

    result = UploadResult()
    cancel_event = threading.Event()
    interrupted = False
    recorded: Set[Future] = set()

    if n_workers < 1:
        raise ValueError("n_workers must be at least 1")
    s3 = S3Uploads(workers=n_workers)
    executor = ThreadPoolExecutor(max_workers=n_workers)
    try:
        for name, path in files.items():
            if not path.is_file():
                # it was checked before; it vanished since, so it is not uploaded
                logger.error(f"File disappeared before upload: {path}")
                if on_message_cb is not None:
                    on_message_cb(f"Error uploading {path}: file does not exist anymore", True)
                result.failed += 1
                if on_overall_progress_cb is not None:
                    on_overall_progress_cb()
                continue

            future = executor.submit(
                upload_file,
                client=client,
                mission_id=mission_id,
                filename=name,
                path=path,
                new_version=name in new_versions,
                on_file_start_cb=on_file_start_cb,
                on_file_progress_cb=on_file_progress_cb,
                cancel_event=cancel_event,
                s3=s3,
            )
            futures[future] = path

        for future in as_completed(futures):
            _resolve_upload_future(
                future=future,
                path=futures[future],
                result=result,
                cancel_event=cancel_event,
                recorded=recorded,
                executor=executor,
                on_message_cb=on_message_cb,
                on_overall_progress_cb=on_overall_progress_cb,
            )

    except KeyboardInterrupt:
        logger.info("Upload interrupted by user, canceling...")
        interrupted = True
        cancel_event.set()
        executor.shutdown(wait=False, cancel_futures=True)
        _wait_for_canceled_workers(futures)
    except BaseException:
        # any other error, e.g. from a callback: stop the transfers as Ctrl+C
        # does, so none of them keeps running after this call has failed
        cancel_event.set()
        executor.shutdown(wait=False, cancel_futures=True)
        _wait_for_canceled_workers(futures)
        raise
    else:
        executor.shutdown(wait=True)
    finally:
        _retain_client_for_workers(client, futures)
        _close_when_workers_exit(s3, futures)

    if interrupted:
        for future, path in futures.items():
            if future in recorded:
                continue
            if not future.done():
                result.canceled += 1
                if on_overall_progress_cb is not None:
                    on_overall_progress_cb()
                continue
            _resolve_upload_future(
                future=future,
                path=path,
                result=result,
                cancel_event=cancel_event,
                recorded=recorded,
                on_message_cb=on_message_cb,
                on_overall_progress_cb=on_overall_progress_cb,
                is_cleanup=True,
            )

    result.elapsed_seconds = monotonic() - start
    if interrupted:
        if on_message_cb is not None:
            on_message_cb("Upload interrupted by user", True)
        # Cleanup is done; hand the Ctrl+C back to the caller.
        raise transfer_interrupted(result)
    return result


def _download_mcap_slice(
    client: AuthenticatedClient,
    *,
    file: File,
    path: Path,
    mcap_slice: McapSlice,
    create_parents: bool = False,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    cancel_event: Optional[threading.Event] = None,
    connections: Optional[DownloadConnections] = None,
) -> Tuple[DownloadState, int]:
    """Write a filtered copy of a remote MCAP, fetching only the bytes it needs.

    `filter_mcap_from_url` only replaces `path` once the slice is complete, so
    a failure or cancellation leaves whatever was there before untouched.
    """
    download_url = _get_file_download(client, file.id)

    if create_parents:
        path.parent.mkdir(parents=True, exist_ok=True)

    def check_cancel() -> None:
        if cancel_event is not None and cancel_event.is_set():
            raise TransferCanceledError("Transfer canceled by user")

    def on_start(total: int) -> None:
        check_cancel()
        if on_file_start_cb is not None:
            on_file_start_cb(path, total)

    # Progress is reported per fetched range, so checking here lets Ctrl+C stop
    # a slice download between requests instead of only once it is complete.
    def on_progress(n: int) -> None:
        check_cancel()
        if on_file_progress_cb is not None:
            on_file_progress_cb(path, n)

    # The shared client holds the connection limit of the whole download.
    slice_connections: Dict[str, Any] = (
        {} if connections is None else {"client": connections.client, "concurrency": connections.connections}
    )
    try:
        result = filter_mcap_from_url(
            download_url,
            path,
            topics=mcap_slice.topics,
            start_time=mcap_slice.start_time,
            end_time=mcap_slice.end_time,
            on_start=on_start,
            on_progress=on_progress,
            cancel_event=cancel_event,
            **slice_connections,
        )
    except Exception as e:
        if cancel_event is not None and cancel_event.is_set():
            logger.info(f"Partial download canceled for {path}")
            return DownloadState.CANCELED, 0
        logger.error(f"Error during partial download of {path}: {describe_error(e)}")
        raise

    # A slice is a different file from the remote one, so the remote hash and
    # size deliberately are not checked here.
    return DownloadState.DOWNLOADED_PARTIAL, result.bytes_fetched


def _resolve_download_future(
    future: Future[Tuple[DownloadState, int]],
    path: Path,
    file: File,
    result: DownloadResult,
    recorded: Set[Future],
    on_message_cb: Optional[OnMessageCb] = None,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
) -> None:
    """Resolves a download future, updates telemetry, and triggers callbacks.

    Like `_resolve_upload_future`, it adds the future to `recorded` before
    any callback runs.
    """
    if future.cancelled():
        result.state_counts[DownloadState.CANCELED] = result.state_counts.get(DownloadState.CANCELED, 0) + 1
        recorded.add(future)
        if on_overall_progress_cb is not None:
            on_overall_progress_cb()
        return

    try:
        state, size_bytes = future.result()
    except Exception as e:
        result.failed += 1
        recorded.add(future)
        logger.error(format_traceback(e))
        if on_message_cb is not None:
            on_message_cb(f"Error downloading {path}: {redact_urls(str(e))}", True)
        if on_overall_progress_cb is not None:
            on_overall_progress_cb()
        return

    result.state_counts[state] = result.state_counts.get(state, 0) + 1

    if state in (
        DownloadState.DOWNLOADED_PARTIAL,
        DownloadState.DOWNLOADED_OK,
        DownloadState.DOWNLOADED_CORRUPTED,
        DownloadState.SKIPPED_OK,
        DownloadState.OVERWRITTEN_OK,
        DownloadState.OVERWRITTEN_CORRUPTED,
    ):
        result.total_bytes += size_bytes
    recorded.add(future)

    if on_message_cb is not None:
        msg = _download_state_message(state, path, file)
        if msg is not None:
            on_message_cb(*msg)

    if on_overall_progress_cb is not None:
        on_overall_progress_cb()


def attachments_folder(path: Path) -> Path:
    """The folder that holds the attachments of the `.mcap` at `path`."""
    return path.with_name(f"{path.stem}_attachments")


def _unique_path(path: Path, taken: Set[Path]) -> Path:
    """`path`, or `name (2).ext` and so on when an earlier attachment took it."""
    candidate = path
    number = 2
    while candidate in taken:
        candidate = path.with_name(f"{path.stem} ({number}){path.suffix}")
        number += 1
    taken.add(candidate)
    return candidate


def _get_indexed_attachments(client: AuthenticatedClient, id: UUID) -> Optional[Tuple[str, List[AttachmentRecord]]]:
    """The attachments the server indexed for the file's active version, and that version.

    None when the server has not indexed the file yet, or predates the index.
    """
    resp = client.get(ATTACHMENTS_URL.format(id))
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    listing = resp.json()
    if not listing.get("indexed"):
        return None
    records = [
        AttachmentRecord(
            name=entry["name"],
            media_type=entry["mediaType"],
            size=int(entry["size"]),
            log_time=int(entry["logTime"] or 0),
            create_time=int(entry["createTime"] or 0),
            offset=int(entry["recordOffset"]),
            length=int(entry["recordLength"]),
        )
        for entry in listing["attachments"]
    ]
    return listing["versionUuid"], records


def download_mcap_attachments(
    client: AuthenticatedClient,
    *,
    file: File,
    folder: Path,
    result: DownloadResult,
    overwrite: bool = False,
    allow_corrupt_files: bool = False,
    on_message_cb: Optional[OnMessageCb] = None,
) -> None:
    """Save the attachments embedded in the remote `.mcap` `file` into `folder`.

    Each attachment is read from the recording on its own, so the messages are
    never transferred. An attachment already in `folder` with the same size and
    CRC is left alone; a different file in its place is only replaced with
    `overwrite`. Counts and bytes go into `result`.
    """

    def tell(message: str, is_error: bool) -> None:
        if on_message_cb is not None:
            on_message_cb(message, is_error)

    if not is_mcap(Path(file.name)):
        tell(
            f"skipped attachments of {file.name}, only .mcap files have attachments",
            False,
        )
        return
    if file.state not in (FileState.OK, FileState.CORRUPTED):
        tell(f"skipped attachments of {file.name}, the file is {file.state.value}", True)
        result.attachments_not_done += 1
        return
    if file.state == FileState.CORRUPTED and not allow_corrupt_files:
        tell(f"skipped attachments of {file.name}, the file is marked as CORRUPTED", True)
        result.attachments_not_done += 1
        return

    try:
        indexed = _get_indexed_attachments(client, file.id)
    except Exception as e:
        tell(f"Error listing the attachments of {file.name}: {redact_urls(str(e))}", True)
        result.attachments_not_done += 1
        return

    try:
        # With the server's index, the download link has to be for the version that index describes.
        stream = HttpRangeReader(_get_file_download(client, file.id, indexed[0] if indexed else None))
    except Exception as e:
        tell(f"Error opening {file.name}: {redact_urls(str(e))}", True)
        result.attachments_not_done += 1
        return
    try:
        try:
            records = indexed[1] if indexed else read_attachment_index(stream)
        except Exception as e:
            tell(
                f"Error reading the attachments of {file.name}: {redact_urls(str(e))}",
                True,
            )
            result.attachments_not_done += 1
            return
        if not records:
            tell(f"{file.name} has no attachments", False)
            return

        taken: Set[Path] = set()
        for record in records:
            path = folder / record.name
            try:
                path = _unique_path(local_attachment_path(folder, record.name), taken)
                matches = local_copy_matches(stream, record, path)
                if matches or (matches is None and not overwrite):
                    result.attachments_present += 1
                    result.total_bytes += record.size
                    unverified = "" if matches else " (the recording stores no CRC to compare it with)"
                    tell(f"skipped {path}, already present{unverified}", False)
                    continue
                if path.exists() and not overwrite:
                    result.attachments_not_done += 1
                    tell(
                        f"skipped {path}, a different file exists (use --overwrite to replace it)",
                        True,
                    )
                    continue
                result.total_bytes += save_attachment(stream, record, path)
                result.attachments_saved += 1
                tell(f"saved attachment {path}", False)
            except KeyboardInterrupt:
                raise
            except Exception as e:
                result.attachments_not_done += 1
                logger.error(format_traceback(e))
                tell(f"Error saving attachment {path}: {redact_urls(str(e))}", True)
    finally:
        stream.close()


def read_mcap_info(client: AuthenticatedClient, *, file: File, metadata: bool = False) -> McapInfo:
    """Read what a remote MCAP says about itself, without downloading its messages."""
    if not is_mcap(Path(file.name)):
        # Only MCAP keeps its index in one place at a known offset. `.bag` and
        # `.db3` would have to be downloaded whole to learn the same.
        raise FileTypeNotSupported(f"only .mcap files can be inspected without downloading them, got {file.name}")

    return read_mcap_info_from_url(_get_file_download(client, file.id), metadata=metadata)


def download_files(
    client: AuthenticatedClient,
    files: Dict[Path, File],
    *,
    overwrite: bool = False,
    allow_corrupt_files: bool = False,
    create_parents: bool = False,
    mcap_slice: Optional[McapSlice] = None,
    concurrency: int = DOWNLOAD_CONNECTIONS,
    n_workers: Optional[int] = None,
    on_overall_progress_cb: Optional[OnOverallProgressCb] = None,
    on_file_start_cb: Optional[OnFileStartCb] = None,
    on_file_progress_cb: Optional[OnFileProgressCb] = None,
    on_message_cb: Optional[OnMessageCb] = None,
) -> DownloadResult:
    """Download `files`, using at most `concurrency` connections to the storage server.

    A large file is fetched in parts over all of them; small files are fetched
    several at a time. `n_workers` is how many files are in progress at once,
    by default `concurrency`.
    """
    start = monotonic()
    futures: Dict[Future[Tuple[DownloadState, int]], Tuple[File, Path]] = {}
    result = DownloadResult()
    cancel_event = threading.Event()
    interrupted = False
    recorded: Set[Future] = set()

    if n_workers is not None and n_workers < 1:
        raise ValueError("n_workers must be at least 1")
    finished = False
    connections = DownloadConnections(concurrency)
    executor = ThreadPoolExecutor(max_workers=n_workers if n_workers is not None else concurrency)
    try:
        for path, file in files.items():
            future = executor.submit(
                download_file,
                client=client,
                file=file,
                path=path,
                overwrite=overwrite,
                allow_corrupt_files=allow_corrupt_files,
                create_parents=create_parents,
                mcap_slice=mcap_slice,
                on_file_start_cb=on_file_start_cb,
                on_file_progress_cb=on_file_progress_cb,
                cancel_event=cancel_event,
                connections=connections,
            )
            futures[future] = (file, path)

        for future in as_completed(futures):
            file, path = futures[future]
            _resolve_download_future(
                future=future,
                path=path,
                file=file,
                result=result,
                recorded=recorded,
                on_message_cb=on_message_cb,
                on_overall_progress_cb=on_overall_progress_cb,
            )

    except KeyboardInterrupt:
        logger.info("Download interrupted by user, canceling...")
        interrupted = True
        cancel_event.set()
        executor.shutdown(wait=False, cancel_futures=True)
        _wait_for_canceled_workers(futures)
    except BaseException:
        # any other error, e.g. from a callback: stop the transfers as Ctrl+C
        # does, so none of them keeps running after this call has failed
        cancel_event.set()
        executor.shutdown(wait=False, cancel_futures=True)
        _wait_for_canceled_workers(futures)
        raise
    else:
        executor.shutdown(wait=True)
        finished = True
    finally:
        _retain_client_for_workers(client, futures)
        if finished:
            connections.close()
        else:
            # After a Ctrl+C or an error the canceled downloads end on their own;
            # one stuck on a silent connection must not hold up the exit.
            connections.close_after(executor)

    if interrupted:
        for future, (file, path) in futures.items():
            if future in recorded:
                continue
            if not future.done():
                result.state_counts[DownloadState.CANCELED] = result.state_counts.get(DownloadState.CANCELED, 0) + 1
                if on_overall_progress_cb is not None:
                    on_overall_progress_cb()
                continue
            _resolve_download_future(
                future=future,
                path=path,
                file=file,
                result=result,
                recorded=recorded,
                on_message_cb=on_message_cb,
                on_overall_progress_cb=on_overall_progress_cb,
            )

    result.elapsed_seconds = monotonic() - start
    if interrupted:
        if on_message_cb is not None:
            on_message_cb("Download interrupted by user", True)
        # Cleanup is done; hand the Ctrl+C back to the caller.
        raise transfer_interrupted(result)
    return result
