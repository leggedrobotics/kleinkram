"""The boto3 clients of one upload run share a session and a connection pool."""

from __future__ import annotations

import math
import os
import threading
from pathlib import Path
from typing import List
from uuid import uuid4

from kleinkram.api import file_transfer
from kleinkram.api.file_transfer import UPLOAD_CONNECTIONS_PER_FILE
from kleinkram.api.file_transfer import UPLOAD_PART_SIZE
from kleinkram.api.file_transfer import S3Uploads
from tests.fake_s3 import fake_s3


def _creds() -> file_transfer.UploadCredentials:
    return file_transfer.UploadCredentials("k", "s", "t", uuid4(), "bucket")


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

    assert len(s3.part_attempts) == math.ceil(size / UPLOAD_PART_SIZE)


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
