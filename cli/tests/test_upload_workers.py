"""How many files `klein upload` uploads at once."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Dict
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from typer.testing import CliRunner

import kleinkram.api.file_transfer
import kleinkram.cli.app
import kleinkram.core
import kleinkram.wrappers
from kleinkram.api.file_transfer import UPLOAD_WORKERS
from kleinkram.api.file_transfer import UploadResult
from kleinkram.api.file_transfer import UploadState
from kleinkram.api.file_transfer import upload_files
from kleinkram.api.query import MissionQuery
from kleinkram.cli.app import app


@pytest.fixture
def runner() -> CliRunner:
    try:
        return CliRunner(mix_stderr=False)  # type: ignore[call-arg]
    except TypeError:  # click >= 8.2 always keeps stderr separate
        return CliRunner()


@pytest.fixture
def fake_upload(monkeypatch, tmp_path) -> MagicMock:
    monkeypatch.setattr(kleinkram.cli.app, "check_version_compatibility", lambda: None)
    monkeypatch.setattr(kleinkram.cli.app, "check_config_compatibility", lambda: True)
    monkeypatch.setattr(kleinkram.cli.app, "LOG_DIR", tmp_path)
    monkeypatch.setattr(kleinkram.cli.app, "LOG_FILE", tmp_path / "log")
    monkeypatch.setattr("kleinkram.cli._upload.AuthenticatedClient", MagicMock)
    upload = MagicMock(return_value=UploadResult(uploaded=1))
    monkeypatch.setattr("kleinkram.core.upload", upload)
    return upload


@pytest.fixture
def data_file(tmp_path: Path) -> Path:
    path = tmp_path / "data.mcap"
    path.write_bytes(b"x")
    return path


@pytest.mark.parametrize("flag", ["--workers", "-j"])
def test_upload_should_pass_the_number_of_workers_to_the_upload(runner, fake_upload, data_file, flag) -> None:
    result = runner.invoke(app, ["--no-verbose", "upload", "-p", "p", "-m", "m", flag, "6", str(data_file)])

    assert result.exit_code == 0, result.output
    assert fake_upload.call_args.kwargs["workers"] == 6


def test_upload_without_workers_should_use_the_default(runner, fake_upload, data_file) -> None:
    result = runner.invoke(app, ["--no-verbose", "upload", "-p", "p", "-m", "m", str(data_file)])

    assert result.exit_code == 0, result.output
    assert fake_upload.call_args.kwargs["workers"] == UPLOAD_WORKERS


def test_upload_with_zero_workers_should_be_refused(runner, fake_upload, data_file) -> None:
    result = runner.invoke(app, ["--no-verbose", "upload", "-p", "p", "-m", "m", "-j", "0", str(data_file)])

    assert result.exit_code == 2
    fake_upload.assert_not_called()


def test_if_workers_is_below_one_core_upload_should_fail_before_contacting_the_server(data_file) -> None:
    client = MagicMock()

    with pytest.raises(ValueError, match="workers"):
        kleinkram.core.upload(client=client, query=MissionQuery(), file_paths=[data_file], workers=0)

    assert client.mock_calls == []


def test_if_n_workers_is_below_one_upload_files_should_fail() -> None:
    with pytest.raises(ValueError, match="n_workers"):
        upload_files(MagicMock(), {}, uuid4(), n_workers=0)


def test_wrapper_upload_should_pass_workers_on(monkeypatch, data_file) -> None:
    core_upload = MagicMock(return_value=UploadResult())
    monkeypatch.setattr(kleinkram.core, "upload", core_upload)

    kleinkram.wrappers.upload(mission_id=uuid4(), files=[data_file], workers=3, client=MagicMock())

    assert core_upload.call_args.kwargs["workers"] == 3


@pytest.mark.parametrize("n_workers", [1, 3, 6])
def test_upload_files_should_upload_n_workers_files_at_once(monkeypatch, tmp_path: Path, n_workers: int) -> None:
    files: Dict[str, Path] = {}
    for i in range(12):  # a multiple of every `n_workers` below
        path = tmp_path / f"f{i}.mcap"
        path.write_bytes(b"x")
        files[path.name] = path

    lock = threading.Lock()
    running = 0
    peak = 0
    # every worker waits until `n_workers` files are in flight, so the peak is exact
    barrier = threading.Barrier(n_workers, timeout=5)

    def fake_upload_file(*_, path: Path, **__):
        nonlocal running, peak
        with lock:
            running += 1
            peak = max(peak, running)
        barrier.wait()
        with lock:
            running -= 1
        return UploadState.UPLOADED, 1

    monkeypatch.setattr(kleinkram.api.file_transfer, "upload_file", fake_upload_file)

    result = upload_files(MagicMock(), files, uuid4(), n_workers=n_workers)

    assert result.uploaded == 12
    assert peak == n_workers
