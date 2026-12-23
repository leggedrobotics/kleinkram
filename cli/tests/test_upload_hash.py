"""The MD5 an upload confirms is read while the upload runs."""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import List
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from kleinkram.api import file_transfer
from kleinkram.api.file_transfer import UploadState
from kleinkram.errors import TransferCanceledError
from kleinkram.utils import b64_md5
from tests.fake_s3 import fake_s3

MIB = 1024 * 1024


def _hash_threads(path: Path) -> List[threading.Thread]:
    return [t for t in threading.enumerate() if t.name == f"md5 {path.name}"]


@pytest.fixture
def server(monkeypatch):
    creds = file_transfer.UploadCredentials("k", "s", "t", uuid4(), "bucket")
    monkeypatch.setattr(file_transfer, "_get_upload_creditials", lambda *a, **k: creds)
    confirm = MagicMock()
    monkeypatch.setattr(file_transfer, "_confirm_file_upload", confirm)
    monkeypatch.setattr(file_transfer, "_cancel_file_upload", MagicMock())
    return creds, confirm


@pytest.mark.parametrize(
    "size, fail_parts_once",
    [
        (5, set()),  # one PutObject
        (30 * MIB + 7, set()),  # four parts
        (30 * MIB + 7, {2}),
        (30 * MIB + 7, {1, 3, 4}),
    ],
)
def test_upload_should_confirm_the_md5_of_the_file_also_when_boto3_sends_parts_again(
    tmp_path: Path, server, monkeypatch, size: int, fail_parts_once
) -> None:
    creds, confirm = server
    # a lead far below the file size, so the reader waits for the upload many times
    monkeypatch.setattr(file_transfer, "HASH_LEAD", MIB)
    path = tmp_path / "a.mcap"
    data = os.urandom(size)
    path.write_bytes(data)

    with fake_s3() as s3:
        s3.fail_parts_once = fail_parts_once
        state = file_transfer.upload_file(MagicMock(), mission_id=uuid4(), filename="a.mcap", path=path, s3_endpoint=s3.url)

    assert state == (UploadState.UPLOADED, size)
    assert s3.objects[f"/bucket/{creds.file_id}"] == data
    assert all(s3.part_attempts[n] == 2 for n in fail_parts_once)
    confirm.assert_called_once()
    assert confirm.call_args.args[1:] == (creds.file_id, b64_md5(path))


def test_upload_should_hash_the_file_during_the_upload_and_not_read_it_again(tmp_path: Path, server, monkeypatch) -> None:
    _, confirm = server
    path = tmp_path / "a.mcap"
    path.write_bytes(os.urandom(3 * MIB))
    expected = b64_md5(path)

    def s3_upload(*_, **__) -> None:
        deadline = time.monotonic() + 5
        while _hash_threads(path) and time.monotonic() < deadline:
            time.sleep(0.01)
        # A read after the upload would see these bytes instead. Size and
        # modification time stay, so the upload does not count as changed.
        before = path.stat()
        with open(path, "r+b") as f:
            f.write(b"changed after the upload")
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))

    monkeypatch.setattr(file_transfer, "_s3_upload", s3_upload)

    state = file_transfer.upload_file(MagicMock(), mission_id=uuid4(), filename="a.mcap", path=path, s3_endpoint="http://x")

    assert state[0] == UploadState.UPLOADED
    assert confirm.call_args.args[2] == expected


def test_if_the_file_exists_already_the_hash_should_stop(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "a.mcap"
    path.write_bytes(b"x" * 64 * MIB)

    def exists(*_, **__):
        raise FileExistsError()

    monkeypatch.setattr(file_transfer, "_get_upload_creditials", exists)

    state = file_transfer.upload_file(MagicMock(), mission_id=uuid4(), filename="a.mcap", path=path, s3_endpoint="http://x")

    assert state == (UploadState.EXISTS, 0)
    deadline = time.monotonic() + 5
    while _hash_threads(path) and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not _hash_threads(path)


def test_background_hash_should_match_b64_md5(tmp_path: Path) -> None:
    path = tmp_path / "a.mcap"
    path.write_bytes(os.urandom(5 * MIB + 3))

    assert file_transfer._BackgroundHash(path, None).result() == b64_md5(path)


def test_background_hash_should_raise_when_canceled(tmp_path: Path) -> None:
    path = tmp_path / "a.mcap"
    path.write_bytes(b"x" * 4 * MIB)
    cancel_event = threading.Event()
    cancel_event.set()

    with pytest.raises(TransferCanceledError):
        file_transfer._BackgroundHash(path, cancel_event).result()


def test_background_hash_should_raise_what_reading_the_file_raised(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        file_transfer._BackgroundHash(tmp_path / "missing.mcap", None).result()


def _wait_until(condition, timeout: float = 5) -> None:
    deadline = time.monotonic() + timeout
    while not condition() and time.monotonic() < deadline:
        time.sleep(0.01)


def test_background_hash_should_stay_at_most_its_lead_ahead_of_the_upload(tmp_path: Path) -> None:
    path = tmp_path / "a.mcap"
    path.write_bytes(os.urandom(8 * MIB))
    file_hash = file_transfer._BackgroundHash(path, None, lead=2 * MIB)

    time.sleep(0.3)
    assert file_hash.hashed == 2 * MIB
    file_hash.sent(3 * MIB)
    _wait_until(lambda: file_hash.hashed == 5 * MIB)
    time.sleep(0.3)
    assert file_hash.hashed == 5 * MIB

    assert file_hash.result() == b64_md5(path)


def test_background_hash_should_stop_while_it_waits_for_the_upload(tmp_path: Path) -> None:
    path = tmp_path / "a.mcap"
    path.write_bytes(os.urandom(4 * MIB))
    cancel_event = threading.Event()
    file_hash = file_transfer._BackgroundHash(path, cancel_event, lead=MIB)
    _wait_until(lambda: file_hash.hashed == MIB)

    cancel_event.set()
    _wait_until(lambda: not _hash_threads(path))

    assert _hash_threads(path) == []
    with pytest.raises(TransferCanceledError):
        file_hash.result()


@pytest.mark.parametrize("change", ["rewrite", "replace", "delete", "unreadable"])
def test_if_the_file_changes_before_the_confirm_the_upload_should_fail(
    tmp_path: Path, server, monkeypatch, change: str
) -> None:
    creds, confirm = server
    cancel = file_transfer._cancel_file_upload
    path = tmp_path / "a.mcap"
    path.write_bytes(os.urandom(MIB))

    def s3_upload(*_, **__) -> None:
        _wait_until(lambda: not _hash_threads(path))
        if change == "rewrite":
            path.write_bytes(os.urandom(2 * MIB))
        elif change == "replace":
            (tmp_path / "new.mcap").write_bytes(os.urandom(MIB))
            os.replace(tmp_path / "new.mcap", path)
        elif change == "delete":
            path.unlink()
        else:
            monkeypatch.setattr(file_transfer.os, "stat", MagicMock(side_effect=PermissionError()))

    monkeypatch.setattr(file_transfer, "_s3_upload", s3_upload)

    with pytest.raises(RuntimeError, match="changed while it was uploaded"):
        file_transfer.upload_file(MagicMock(), mission_id=uuid4(), filename="a.mcap", path=path, s3_endpoint="http://x")

    confirm.assert_not_called()
    assert cancel.call_args.args[1] == creds.file_id  # type: ignore[attr-defined]
