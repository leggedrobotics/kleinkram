"""Downloads in parts over parallel connections: `_url_download` and `download_files`."""

from __future__ import annotations

import base64
import hashlib
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Callable
from typing import Iterator
from typing import List
from typing import Optional
from typing import Tuple
from unittest.mock import Mock

import httpx
import pytest

from kleinkram.api import file_transfer
from kleinkram.api import retry
from kleinkram.api.file_transfer import DownloadState
from kleinkram.api.file_transfer import McapSlice
from kleinkram.api.file_transfer import _PartScheduler
from kleinkram.api.file_transfer import _url_download
from kleinkram.api.file_transfer import download_files
from kleinkram.api.mcap_filter import McapFilterResult
from kleinkram.errors import TransferCanceledError
from kleinkram.models import FileState
from tests.test_transfer_cancel import _remote_file

URL = "https://s3.example.com/bucket/file.mcap?X-Amz-Signature=secret"
PART = 10
BLOB = bytes(range(95))  # ten parts, the last one short


def md5(data: bytes) -> str:
    return base64.b64encode(hashlib.md5(data).digest()).decode()


def requested_range(request: httpx.Request) -> Tuple[int, int]:
    match = re.fullmatch(r"bytes=(\d+)-(\d+)", request.headers["Range"])
    assert match is not None
    return int(match.group(1)), int(match.group(2)) + 1


def partial_content(blob: bytes, request: httpx.Request, body: Optional[Iterator[bytes]] = None) -> httpx.Response:
    start, end = requested_range(request)
    headers = {"Content-Range": f"bytes {start}-{end - 1}/{len(blob)}"}
    return httpx.Response(206, headers=headers, content=body if body is not None else iter([blob[start:end]]))


@pytest.fixture(autouse=True)
def small_parts(monkeypatch) -> None:
    monkeypatch.setattr(file_transfer, "DOWNLOAD_PART_SIZE", PART)
    monkeypatch.setattr(file_transfer, "DOWNLOAD_READ_SIZE", 4)


@pytest.fixture
def sleeps(monkeypatch) -> List[float]:
    recorded: List[float] = []

    def fake_sleep(seconds: float, cancel_event) -> bool:
        recorded.append(seconds)
        return False

    monkeypatch.setattr(retry, "_sleep", fake_sleep)
    return recorded


def serve(monkeypatch, handler: Callable[[httpx.Request], httpx.Response]) -> List[httpx.Request]:
    requests: List[httpx.Request] = []
    lock = threading.Lock()

    def record(request: httpx.Request) -> httpx.Response:
        with lock:
            requests.append(request)
        return handler(request)

    monkeypatch.setattr(
        file_transfer, "_storage_client", lambda connections: httpx.Client(transport=httpx.MockTransport(record))
    )
    return requests


def test_should_write_every_part_at_its_offset_and_return_the_md5(tmp_path: Path, monkeypatch) -> None:
    requests = serve(monkeypatch, lambda request: partial_content(BLOB, request))
    path = tmp_path / "file.mcap"

    digest = _url_download(URL, path=path, size=len(BLOB))

    assert path.read_bytes() == BLOB
    assert digest == md5(BLOB)
    assert sorted(requested_range(r) for r in requests) == [(s, min(s + PART, len(BLOB))) for s in range(0, 95, PART)]
    assert list(tmp_path.iterdir()) == [path]


def test_should_report_progress_for_every_byte(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: partial_content(BLOB, request))
    progress: List[int] = []
    lock = threading.Lock()

    def on_progress(_path: Path, n: int) -> None:
        with lock:
            progress.append(n)

    _url_download(URL, path=tmp_path / "file.mcap", size=len(BLOB), on_file_progress_cb=on_progress)

    assert sum(progress) == len(BLOB)


def test_if_a_part_breaks_off_should_resume_it_from_the_last_received_byte(tmp_path: Path, monkeypatch, sleeps) -> None:
    broken = threading.Event()

    def breaks_off() -> Iterator[bytes]:
        yield BLOB[10:14]
        raise httpx.ReadError("connection reset")

    def handler(request: httpx.Request) -> httpx.Response:
        if requested_range(request) == (10, 20) and not broken.is_set():
            broken.set()
            return partial_content(BLOB, request, body=breaks_off())
        return partial_content(BLOB, request)

    requests = serve(monkeypatch, handler)
    path = tmp_path / "file.mcap"

    digest = _url_download(URL, path=path, size=len(BLOB))

    assert (14, 20) in [requested_range(r) for r in requests]
    assert len(sleeps) == 1
    assert path.read_bytes() == BLOB
    assert digest == md5(BLOB)


def test_if_a_part_fails_should_remove_the_partial_file_and_keep_the_existing_one(tmp_path: Path, monkeypatch, sleeps) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if requested_range(request)[0] == 30:
            return httpx.Response(404)
        return partial_content(BLOB, request)

    serve(monkeypatch, handler)
    path = tmp_path / "file.mcap"
    path.write_bytes(b"previous version")

    with pytest.raises(RuntimeError, match="HTTP 404"):
        _url_download(URL, path=path, size=len(BLOB), overwrite=True)

    assert path.read_bytes() == b"previous version"
    assert list(tmp_path.iterdir()) == [path]
    assert sleeps == []


def test_if_the_server_ignores_range_should_fail_instead_of_writing_wrong_bytes(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: httpx.Response(200, content=iter([BLOB])))
    path = tmp_path / "file.mcap"

    with pytest.raises(RuntimeError, match="Expected 206"):
        _url_download(URL, path=path, size=len(BLOB))

    assert list(tmp_path.iterdir()) == []


def test_if_the_server_sends_too_much_should_fail(tmp_path: Path, monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        start, end = requested_range(request)
        return partial_content(BLOB, request, body=iter([BLOB[start:end] + b"extra"]))

    serve(monkeypatch, handler)

    with pytest.raises(RuntimeError, match="more than the requested"):
        _url_download(URL, path=tmp_path / "file.mcap", size=len(BLOB))


@pytest.mark.parametrize("content", [b"", BLOB], ids=["empty", "stale-size"])
def test_if_size_is_zero_should_download_the_whole_object(tmp_path: Path, monkeypatch, content: bytes) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"Content-Length": str(len(content))}, content=iter([content]))

    requests = serve(monkeypatch, handler)
    path = tmp_path / "empty.mcap"
    totals = []
    progress = []

    digest = _url_download(
        URL,
        path=path,
        size=0,
        on_file_start_cb=lambda _path, size: totals.append(size),
        on_file_progress_cb=lambda _path, n: progress.append(n),
    )

    assert len(requests) == 1
    assert requests[0].method == "GET"
    assert "Range" not in requests[0].headers
    assert path.read_bytes() == content
    assert digest == md5(content)
    assert totals == [len(content)]
    assert sum(progress) == len(content)


def test_if_size_is_zero_and_the_object_is_missing_should_leave_no_file(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: httpx.Response(404))
    with pytest.raises(RuntimeError, match="HTTP 404"):
        _url_download(URL, path=tmp_path / "missing.mcap", size=0)
    assert list(tmp_path.iterdir()) == []


def test_if_size_is_zero_should_count_bytes_received_without_a_content_length(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: httpx.Response(200, content=iter([BLOB])))
    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, file_id: URL)
    path = tmp_path / "file.mcap"
    remote = _remote_file(path.name, size=0, hash_=md5(BLOB))

    state = file_transfer.download_file(None, file=remote, path=path)  # type: ignore[arg-type]

    assert state == (DownloadState.DOWNLOADED_OK, len(BLOB))
    assert path.read_bytes() == BLOB
    assert file_transfer.download_file(None, file=remote, path=path) == (DownloadState.SKIPPED_OK, 0)  # type: ignore[arg-type]


def test_if_size_is_zero_without_a_content_length_should_report_an_unknown_total(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: httpx.Response(200, content=iter([BLOB])))
    totals = []
    progress = []

    _url_download(
        URL,
        path=tmp_path / "file.mcap",
        size=0,
        on_file_start_cb=lambda _path, size: totals.append(size),
        on_file_progress_cb=lambda _path, n: progress.append(n),
    )

    assert totals == [None]
    assert sum(progress) == len(BLOB)


def test_if_size_is_zero_should_resume_from_the_length_in_the_response(tmp_path: Path, monkeypatch, sleeps) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "Range" not in request.headers:
            return httpx.Response(200, headers={"Content-Length": str(len(BLOB))}, content=iter([BLOB[:8]]))
        return partial_content(BLOB, request)

    requests = serve(monkeypatch, handler)
    path = tmp_path / "file.mcap"
    digest = _url_download(URL, path=path, size=0)

    assert len(requests) == 2
    assert requested_range(requests[1]) == (8, len(BLOB))
    assert digest == md5(BLOB)
    assert path.read_bytes() == BLOB


def test_if_length_is_unknown_should_restart_a_broken_stream(tmp_path: Path, monkeypatch, sleeps) -> None:
    def broken() -> Iterator[bytes]:
        yield BLOB[:12]
        raise httpx.ReadError("connection reset")

    bodies = iter([broken(), iter([b"short"])])
    requests = serve(monkeypatch, lambda request: httpx.Response(200, content=next(bodies)))
    path = tmp_path / "file.mcap"
    digest = _url_download(URL, path=path, size=0)

    assert len(requests) == 2
    assert all("Range" not in r.headers for r in requests)
    assert digest == md5(b"short")
    assert path.read_bytes() == b"short"


@pytest.mark.parametrize("size", [0, len(BLOB)])
def test_if_the_hash_is_wrong_should_not_create_the_target(tmp_path: Path, monkeypatch, size: int) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return partial_content(BLOB, request) if size else httpx.Response(200, content=iter([BLOB]))

    serve(monkeypatch, handler)
    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, file_id: URL)
    path = tmp_path / "file.mcap"
    remote = _remote_file(path.name, size=size, hash_=md5(b"other"))

    state = file_transfer.download_file(None, file=remote, path=path)  # type: ignore[arg-type]

    assert state == (DownloadState.DOWNLOADED_INVALID_HASH, 0)
    assert list(tmp_path.iterdir()) == []


def test_if_canceled_should_stop_and_remove_the_partial_file(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: partial_content(BLOB, request))
    cancel_event = threading.Event()
    path = tmp_path / "file.mcap"

    with pytest.raises(TransferCanceledError):
        _url_download(
            URL,
            path=path,
            size=len(BLOB),
            cancel_event=cancel_event,
            on_file_progress_cb=lambda _path, _n: cancel_event.set(),
        )

    assert list(tmp_path.iterdir()) == []


def test_should_never_use_more_connections_than_the_concurrency(tmp_path: Path, monkeypatch) -> None:
    active = 0
    peak = 0
    lock = threading.Lock()

    def slow_body(data: bytes) -> Iterator[bytes]:
        nonlocal active
        try:
            time.sleep(0.01)
            yield data
        finally:
            with lock:
                active -= 1

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        start, end = requested_range(request)
        return partial_content(BLOB, request, body=slow_body(BLOB[start:end]))

    serve(monkeypatch, handler)
    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, file_id: URL)
    files = {tmp_path / f"{i}.mcap": _remote_file(f"{i}.mcap", size=len(BLOB), hash_=md5(BLOB)) for i in range(5)}

    result = download_files(None, files, concurrency=3)  # type: ignore[arg-type]

    assert result.state_counts == {DownloadState.DOWNLOADED_OK: 5}
    assert 1 < peak <= 3
    assert all(path.read_bytes() == BLOB for path in files)


def test_should_run_the_parts_of_the_file_that_started_first_first() -> None:
    scheduler = _PartScheduler(1)
    release = threading.Event()
    order: List[Tuple[int, int]] = []
    scheduler.submit((-1, 0), release.wait)  # holds the only thread while the others queue up
    futures = [scheduler.submit(p, order.append, p) for p in [(1, 0), (0, 1), (0, 0)]]

    release.set()
    for future in futures:
        future.result(timeout=5)
    scheduler.shutdown()

    assert order == [(0, 0), (0, 1), (1, 0)]


def test_if_the_download_is_stopped_a_part_should_send_no_further_request(tmp_path: Path, monkeypatch) -> None:
    requests = serve(monkeypatch, lambda request: partial_content(BLOB, request))
    out = file_transfer._PartFile(tmp_path / "file.mcap", len(BLOB))

    try:
        with pytest.raises(TransferCanceledError):
            file_transfer._download_part(
                file_transfer._storage_client(1),
                file_transfer._DownloadUrl(URL, None),
                out=out,
                start=10,
                end=20,
                size=len(BLOB),
                name="file.mcap",
                on_progress=lambda _n: None,
                stop=lambda: True,
                wake=threading.Event(),
            )
    finally:
        out.discard()

    assert requests == []


def test_should_leave_a_file_planted_at_the_part_name_untouched(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: partial_content(BLOB, request))
    victim = tmp_path / "victim"
    victim.write_bytes(b"keep me")
    (tmp_path / "file.mcap.part").symlink_to(victim)
    path = tmp_path / "file.mcap"

    _url_download(URL, path=path, size=len(BLOB))

    assert path.read_bytes() == BLOB
    assert victim.read_bytes() == b"keep me"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["file.mcap", "file.mcap.part", "victim"]


def test_should_give_the_downloaded_file_the_mode_open_would_give_it(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: partial_content(BLOB, request))
    path = tmp_path / "file.mcap"

    _url_download(URL, path=path, size=len(BLOB))

    reference = tmp_path / "reference"
    reference.touch()
    assert path.stat().st_mode == reference.stat().st_mode


def test_if_a_part_fails_should_stop_the_queued_parts_at_once(tmp_path: Path, monkeypatch, sleeps) -> None:
    failed = threading.Event()

    def handler(request: httpx.Request) -> httpx.Response:
        start, _end = requested_range(request)
        if start == 0:
            failed.wait(timeout=5)  # the first part is slow; the hash waits for it
        if start == 10:
            failed.set()
            return httpx.Response(404)
        return partial_content(BLOB, request)

    requests = serve(monkeypatch, handler)

    with pytest.raises(RuntimeError, match="HTTP 404"):
        _url_download(URL, path=tmp_path / "file.mcap", size=len(BLOB), connections=file_transfer.DownloadConnections(2))

    assert sorted(requested_range(r)[0] for r in requests) == [0, 10]
    assert list(tmp_path.iterdir()) == []


def test_if_closed_after_running_downloads_should_close_the_client_once_they_end() -> None:
    connections = file_transfer.DownloadConnections(1)
    users = ThreadPoolExecutor(1)
    release = threading.Event()
    users.submit(release.wait)

    connections.close_after(users)
    time.sleep(0.05)
    assert not connections.client.is_closed
    release.set()

    deadline = time.monotonic() + 5
    while not connections.client.is_closed and time.monotonic() < deadline:
        time.sleep(0.01)
    assert connections.client.is_closed


def test_if_the_scheduler_is_shut_down_should_refuse_new_parts() -> None:
    scheduler = _PartScheduler(1)
    scheduler.shutdown()

    with pytest.raises(TransferCanceledError):
        scheduler.submit((0, 0), lambda: None)


def test_if_a_part_fails_should_wake_the_parts_waiting_to_retry(tmp_path: Path, monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if requested_range(request)[0] == 0:
            return httpx.Response(429, headers={"Retry-After": "30"})
        return httpx.Response(404)

    serve(monkeypatch, handler)
    started = time.monotonic()

    with pytest.raises(RuntimeError, match="HTTP 404"):
        _url_download(URL, path=tmp_path / "file.mcap", size=len(BLOB), connections=file_transfer.DownloadConnections(2))

    assert time.monotonic() - started < 5
    assert list(tmp_path.iterdir()) == []


def test_if_canceled_before_an_empty_download_should_keep_the_existing_file(tmp_path: Path) -> None:
    path = tmp_path / "empty.mcap"
    path.write_bytes(b"previous version")
    cancel_event = threading.Event()
    cancel_event.set()

    with pytest.raises(TransferCanceledError):
        _url_download(URL, path=path, size=0, overwrite=True, cancel_event=cancel_event)

    assert path.read_bytes() == b"previous version"
    assert list(tmp_path.iterdir()) == [path]


def test_if_n_workers_is_below_one_should_fail() -> None:
    with pytest.raises(ValueError, match="n_workers"):
        download_files(None, {}, n_workers=0)  # type: ignore[arg-type]


def test_should_fetch_mcap_slices_over_the_shared_connections(tmp_path: Path, monkeypatch) -> None:
    seen = {}

    def fake_filter(url, dest, **kwargs):
        seen.update(kwargs)
        return McapFilterResult()

    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, file_id: URL)
    monkeypatch.setattr(file_transfer, "filter_mcap_from_url", fake_filter)

    with file_transfer.DownloadConnections(3) as connections:
        file_transfer._download_mcap_slice(
            None,  # type: ignore[arg-type]
            file=_remote_file("a.mcap", size=len(BLOB)),
            path=tmp_path / "a.mcap",
            mcap_slice=McapSlice(topics=["/imu"]),
            connections=connections,
        )

    assert seen["client"] is connections.client
    assert seen["concurrency"] == 3


def test_if_canceled_while_its_parts_are_queued_should_stop_without_waiting(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: partial_content(BLOB, request))
    connections = file_transfer.DownloadConnections(1)
    release = threading.Event()
    connections.scheduler.submit((-1, 0), release.wait)  # another file holds the only connection
    cancel_event = threading.Event()
    errors: List[BaseException] = []

    def download() -> None:
        try:
            _url_download(URL, path=tmp_path / "file.mcap", size=len(BLOB), cancel_event=cancel_event, connections=connections)
        except BaseException as e:
            errors.append(e)

    thread = threading.Thread(target=download)
    thread.start()
    time.sleep(0.1)
    cancel_event.set()
    thread.join(timeout=5)
    stuck = thread.is_alive()
    release.set()
    connections.close()

    assert not stuck
    assert [type(e) for e in errors] == [TransferCanceledError]
    assert list(tmp_path.iterdir()) == []


def test_if_a_part_fails_with_timeout_error_should_raise_it(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: partial_content(BLOB, request))
    errors: List[BaseException] = []

    def on_progress(_path: Path, _done: int) -> None:
        raise TimeoutError("callback timed out")

    def download() -> None:
        try:
            _url_download(URL, path=tmp_path / "file.mcap", size=len(BLOB), on_file_progress_cb=on_progress)
        except BaseException as e:
            errors.append(e)

    thread = threading.Thread(target=download, daemon=True)
    thread.start()
    thread.join(timeout=5)

    assert not thread.is_alive()
    assert [type(e) for e in errors] == [TimeoutError]
    assert list(tmp_path.iterdir()) == []


def test_if_the_object_has_another_size_should_fail(tmp_path: Path, monkeypatch) -> None:
    larger = BLOB + b"more"
    serve(monkeypatch, lambda request: partial_content(larger, request))

    with pytest.raises(RuntimeError, match="Content-Range"):
        _url_download(URL, path=tmp_path / "file.mcap", size=len(BLOB))

    assert list(tmp_path.iterdir()) == []


def test_if_the_download_has_the_wrong_hash_should_keep_the_file_it_would_overwrite(tmp_path: Path, monkeypatch) -> None:
    serve(monkeypatch, lambda request: partial_content(BLOB, request))
    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, file_id: URL)
    path = tmp_path / "file.mcap"
    path.write_bytes(b"previous version")
    remote = _remote_file("file.mcap", size=len(BLOB), hash_=md5(b"something else"))

    state = file_transfer.download_file(None, file=remote, path=path, overwrite=True)  # type: ignore[arg-type]

    assert state == (DownloadState.DOWNLOADED_INVALID_HASH, 0)
    assert path.read_bytes() == b"previous version"
    assert list(tmp_path.iterdir()) == [path]


@pytest.mark.parametrize("state", [FileState.OK, FileState.CORRUPTED])
def test_if_an_existing_file_has_the_same_size_without_a_remote_hash_should_skip_it(
    state: FileState, tmp_path: Path, monkeypatch
) -> None:
    path = tmp_path / "file.mcap"
    path.write_bytes(BLOB)
    remote = replace(_remote_file(path.name, size=len(BLOB)), hash=None, state=state)
    get_url = Mock()
    monkeypatch.setattr(file_transfer, "_get_file_download", get_url)

    result = file_transfer.download_file(None, file=remote, path=path, allow_corrupt_files=True)  # type: ignore[arg-type]

    expected = DownloadState.SKIPPED_UNVERIFIED if state == FileState.OK else DownloadState.SKIPPED_CORRUPTED_LOCAL_UNVERIFIED
    assert result == (expected, 0)
    get_url.assert_not_called()
    assert path.read_bytes() == BLOB
    message, is_error = file_transfer._download_state_message(expected, path, remote)
    assert "same size" in message
    assert "no hash" in message
    assert "hash ok" not in message
    assert is_error == (state == FileState.CORRUPTED)


@pytest.mark.parametrize(
    "state",
    [DownloadState.SKIPPED_UNVERIFIED, DownloadState.SKIPPED_CORRUPTED_LOCAL_UNVERIFIED],
)
def test_if_a_file_is_skipped_without_a_remote_hash_should_count_it_as_done(state: DownloadState) -> None:
    assert state not in file_transfer.DOWNLOAD_STATES_NOT_DONE


@pytest.mark.parametrize("state", [FileState.OK, FileState.CORRUPTED])
def test_if_overwrite_is_requested_without_a_remote_hash_should_replace_the_same_size_file(
    state: FileState, tmp_path: Path, monkeypatch
) -> None:
    requests = serve(monkeypatch, lambda request: partial_content(BLOB, request))
    monkeypatch.setattr(file_transfer, "_get_file_download", lambda client, file_id: URL)
    path = tmp_path / "file.mcap"
    path.write_bytes(b"x" * len(BLOB))
    remote = replace(_remote_file(path.name, size=len(BLOB)), hash=None, state=state)
    local_hash = Mock()
    monkeypatch.setattr(file_transfer, "b64_md5", local_hash)

    result = file_transfer.download_file(  # type: ignore[arg-type]
        None, file=remote, path=path, overwrite=True, allow_corrupt_files=True
    )

    expected = DownloadState.OVERWRITTEN_OK if state == FileState.OK else DownloadState.OVERWRITTEN_CORRUPTED
    assert result == (expected, len(BLOB))
    assert requests
    assert path.read_bytes() == BLOB
    local_hash.assert_not_called()


def test_if_an_existing_file_has_a_different_size_without_a_remote_hash_should_keep_it(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "file.mcap"
    path.write_bytes(b"short")
    remote = replace(_remote_file(path.name, size=len(BLOB)), hash=None)
    get_url = Mock()
    monkeypatch.setattr(file_transfer, "_get_file_download", get_url)

    result = file_transfer.download_file(None, file=remote, path=path)  # type: ignore[arg-type]

    assert result == (DownloadState.SKIPPED_FILE_SIZE_MISMATCH, 0)
    get_url.assert_not_called()
    assert path.read_bytes() == b"short"


def test_if_an_existing_file_matches_the_remote_hash_should_report_a_verified_skip(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "file.mcap"
    path.write_bytes(BLOB)
    remote = _remote_file(path.name, size=len(BLOB), hash_=md5(BLOB))
    get_url = Mock()
    monkeypatch.setattr(file_transfer, "_get_file_download", get_url)

    result = file_transfer.download_file(None, file=remote, path=path)  # type: ignore[arg-type]

    assert result == (DownloadState.SKIPPED_OK, 0)
    get_url.assert_not_called()
    assert file_transfer._download_state_message(result[0], path, remote) == (
        f"skipped {path} already downloaded (hash ok)",
        False,
    )


def test_if_the_url_has_expired_should_request_a_new_one(tmp_path: Path, monkeypatch, sleeps) -> None:
    fresh = URL.replace("secret", "fresh")

    def handler(request: httpx.Request) -> httpx.Response:
        if "fresh" not in str(request.url):
            return httpx.Response(403)
        return partial_content(BLOB, request)

    requests = serve(monkeypatch, handler)
    path = tmp_path / "file.mcap"

    digest = _url_download(URL, path=path, size=len(BLOB), renew_url=lambda: fresh)

    assert digest == md5(BLOB)
    assert path.read_bytes() == BLOB
    assert sleeps == []
    assert sum("fresh" in str(r.url) for r in requests) == 10
