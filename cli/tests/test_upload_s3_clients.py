"""The boto3 clients of one upload run share a session and a connection pool."""

from __future__ import annotations

import os
import threading
from concurrent.futures import Future
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import List
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from kleinkram.api import file_transfer
from kleinkram.api.file_transfer import UPLOAD_CONNECTIONS_PER_FILE
from kleinkram.api.file_transfer import UPLOAD_PART_SIZE
from kleinkram.api.file_transfer import S3Uploads
from tests.fake_s3 import fake_s3


def _creds(access_key: str = "k") -> file_transfer.UploadCredentials:
    return file_transfer.UploadCredentials(access_key, "s", "t", uuid4(), "bucket")


def _upload_files_one_after_another(tmp_path: Path, url: str, shared: bool, n_files: int) -> None:
    path = tmp_path / "a.mcap"
    path.write_bytes(os.urandom(3 * UPLOAD_PART_SIZE))
    s3 = S3Uploads()
    for _ in range(n_files):
        file_transfer._s3_upload(path, endpoint=url, credentials=_creds(), s3=s3 if shared else None)


def test_files_of_one_run_should_reuse_the_open_connections(tmp_path: Path) -> None:
    with fake_s3() as s3:
        _upload_files_one_after_another(tmp_path, s3.url, shared=True, n_files=6)

    assert s3.connections <= UPLOAD_CONNECTIONS_PER_FILE


def test_if_no_clients_are_shared_every_file_should_open_its_own_connections(tmp_path: Path) -> None:
    # the counterpart of the test above, so it cannot pass for another reason
    with fake_s3() as s3:
        _upload_files_one_after_another(tmp_path, s3.url, shared=False, n_files=6)

    assert s3.connections >= 6


def test_upload_should_send_parts_of_upload_part_size(tmp_path: Path) -> None:
    path = tmp_path / "a.mcap"
    size = UPLOAD_PART_SIZE * 5 // 2
    path.write_bytes(os.urandom(size))

    with fake_s3() as s3:
        file_transfer._s3_upload(path, endpoint=s3.url, credentials=_creds())

    assert s3.part_sizes == {1: UPLOAD_PART_SIZE, 2: UPLOAD_PART_SIZE, 3: size - 2 * UPLOAD_PART_SIZE}


def test_concurrent_uploads_through_one_pool_should_each_use_their_own_credentials(tmp_path: Path) -> None:
    n_files = 6
    s3_uploads = S3Uploads(workers=n_files)
    uploads = []
    for i in range(n_files):
        path = tmp_path / f"{i}.mcap"
        path.write_bytes(os.urandom(2 * UPLOAD_PART_SIZE + i))
        uploads.append((path, _creds(f"key{i}")))

    with fake_s3() as s3:
        s3.latency = 0.05  # keeps the uploads overlapping
        with ThreadPoolExecutor(max_workers=n_files) as executor:
            done = [
                executor.submit(file_transfer._s3_upload, path, endpoint=s3.url, credentials=creds, s3=s3_uploads)
                for path, creds in uploads
            ]
            for future in done:
                future.result()

    for path, creds in uploads:
        key = f"/bucket/{creds.file_id}"
        assert s3.objects[key] == path.read_bytes()
        assert s3.access_keys[key] == {creds.access_key}


def test_clients_should_be_created_safely_from_many_threads() -> None:
    s3 = S3Uploads(workers=16)
    clients: List[object] = []
    errors: List[BaseException] = []
    start = threading.Barrier(16)

    def create() -> None:
        start.wait()
        try:
            clients.append(s3.client("http://127.0.0.1:1", _creds()))
        except BaseException as e:
            errors.append(e)

    threads = [threading.Thread(target=create) for _ in range(16)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert errors == []
    assert len({id(c._endpoint.http_session) for c in clients}) == 1  # type: ignore[attr-defined]


def test_pool_should_hold_the_connections_of_all_workers() -> None:
    client = S3Uploads(workers=6).client("http://127.0.0.1:1", _creds())

    assert client.meta.config.max_pool_connections == 6 * UPLOAD_CONNECTIONS_PER_FILE


class _CountingS3Uploads(S3Uploads):
    def __init__(self) -> None:
        super().__init__()
        self.closed = 0

    def close(self) -> None:
        self.closed += 1


def test_pool_should_close_at_once_if_no_worker_is_running() -> None:
    s3 = _CountingS3Uploads()
    finished: Future = Future()
    finished.set_result(None)

    file_transfer._close_when_workers_exit(s3, {finished: Path("a")})

    assert s3.closed == 1


def test_pool_should_close_when_the_last_running_worker_exits() -> None:
    s3 = _CountingS3Uploads()
    first: Future = Future()
    second: Future = Future()

    file_transfer._close_when_workers_exit(s3, {first: Path("a"), second: Path("b")})
    first.set_result(None)
    assert s3.closed == 0
    second.set_exception(RuntimeError())

    assert s3.closed == 1


@pytest.mark.parametrize("error", [RuntimeError, KeyboardInterrupt])
def test_upload_files_should_close_the_pool_if_the_run_fails(tmp_path: Path, monkeypatch, error) -> None:
    created: List[_CountingS3Uploads] = []

    def counting_s3_uploads(*, workers: int) -> _CountingS3Uploads:
        created.append(_CountingS3Uploads())
        return created[-1]

    def raise_error() -> None:
        raise error()

    monkeypatch.setattr(file_transfer, "S3Uploads", counting_s3_uploads)
    monkeypatch.setattr(file_transfer, "upload_file", lambda **_: (file_transfer.UploadState.UPLOADED, 1))
    path = tmp_path / "a.mcap"
    path.write_bytes(b"x")

    with pytest.raises(BaseException):
        file_transfer.upload_files(MagicMock(), {"a.mcap": path}, uuid4(), on_overall_progress_cb=raise_error)

    assert created[0].closed == 1
