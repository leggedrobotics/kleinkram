"""\
presigned storage URLs keep their host and path but lose the credentials in
their query string wherever the CLI prints or logs them (`kleinkram/redact.py`)
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest

import kleinkram.cli.app
from kleinkram.api.retry import describe_error
from kleinkram.cli.app import app
from kleinkram.redact import redact_urls

PRESIGNED = (
    "https://s3.example.org/bucket/7f0c/recording.mcap"
    "?X-Amz-Algorithm=AWS4-HMAC-SHA256"
    "&X-Amz-Credential=AKIAEXAMPLE%2F20260101%2Fus-east-1%2Fs3%2Faws4_request"
    "&X-Amz-Date=20260101T000000Z&X-Amz-Expires=3600"
    "&X-Amz-Security-Token=session-token-value"
    "&X-Amz-SignedHeaders=host"
    "&X-Amz-Signature=0123456789abcdef"
)
SECRETS = ("AKIAEXAMPLE", "session-token-value", "0123456789abcdef")


def _status_error(status: int = 403) -> httpx.HTTPStatusError:
    request = httpx.Request("GET", PRESIGNED)
    response = httpx.Response(status, request=request, text="<Error>AccessDenied</Error>")
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as e:
        return e
    raise AssertionError("unreachable")


def test_should_keep_host_and_path_and_drop_the_signature():
    redacted = redact_urls(f"Client error for url '{PRESIGNED}'")

    assert "https://s3.example.org/bucket/7f0c/recording.mcap?" in redacted
    assert "X-Amz-Signature=REDACTED" in redacted
    assert not any(secret in redacted for secret in SECRETS)


def test_should_leave_other_query_parameters_alone():
    url = "http://localhost:3000/files?take=10&skip=0"

    assert redact_urls(url) == url


def test_should_drop_the_signature_from_a_described_request_error():
    error = httpx.ReadError(f"connection reset while reading {PRESIGNED}")

    described = describe_error(error)

    assert "s3.example.org/bucket" in described
    assert not any(secret in described for secret in SECRETS)


@pytest.fixture
def log_file(monkeypatch, tmp_path):
    monkeypatch.setattr(kleinkram.cli.app, "LOG_DIR", tmp_path)
    monkeypatch.setattr(kleinkram.cli.app, "LOG_FILE", tmp_path / "klein.log")
    monkeypatch.setattr(kleinkram.cli.app, "check_version_compatibility", lambda: None)
    monkeypatch.setattr(kleinkram.cli.app, "check_config_compatibility", lambda: True)
    return tmp_path / "klein.log"


@pytest.mark.parametrize("mode", ["--verbose", "--no-verbose"])
def test_if_a_presigned_download_fails_the_output_and_the_log_show_no_signature(monkeypatch, capsys, log_file, mode):
    def fail(**_: Any) -> None:
        raise _status_error()

    monkeypatch.setattr("kleinkram.cli._download.AuthenticatedClient", MagicMock)
    monkeypatch.setattr("kleinkram.core.download", fail)
    config = MagicMock()
    config.endpoint.api = "http://localhost:3000"
    monkeypatch.setattr("kleinkram.cli.error_handling.get_config", lambda: config)

    # `logging.basicConfig` only adds the CLI's log file to a root logger
    # without handlers, and pytest has added its own
    root = logging.getLogger()
    monkeypatch.setattr(root, "handlers", [])
    monkeypatch.setattr(root, "level", root.level)
    try:
        with pytest.raises(SystemExit) as exit_info:
            app([mode, "--log-level", "INFO", "download", "-p", "p", "-m", "m", "--dest", str(log_file.parent), "*"])
    finally:
        for handler in root.handlers:
            handler.close()
    assert exit_info.value.code == 1

    printed = capsys.readouterr().err
    logged = log_file.read_text()
    for text in (printed, logged):
        assert not any(secret in text for secret in SECRETS)
    assert "s3.example.org/bucket/7f0c/recording.mcap" in logged
    assert "403" in printed


def test_should_drop_the_signature_from_a_failed_transfer_message():
    from kleinkram.api import file_transfer

    messages = []
    future = MagicMock()
    future.result.side_effect = _status_error(500)
    future.cancelled.return_value = False
    file_transfer._resolve_download_future(
        future,
        path=Path("recording.mcap"),
        file=MagicMock(),
        result=file_transfer.DownloadResult(),
        recorded=set(),
        on_message_cb=lambda message, is_error: messages.append(message),
    )

    assert messages and "recording.mcap" in messages[0]
    assert not any(secret in messages[0] for secret in SECRETS)


def test_if_debug_shows_the_traceback_it_shows_no_signature(monkeypatch, capsys, log_file):
    def fail(**_: Any) -> None:
        raise _status_error()

    monkeypatch.setattr("kleinkram.cli._download.AuthenticatedClient", MagicMock)
    monkeypatch.setattr("kleinkram.core.download", fail)
    config = MagicMock()
    config.endpoint.api = "http://localhost:3000"
    monkeypatch.setattr("kleinkram.cli.error_handling.get_config", lambda: config)

    with pytest.raises(SystemExit) as exit_info:
        app(["--debug", "download", "-p", "p", "-m", "m", "--dest", str(log_file.parent), "*"])
    assert exit_info.value.code == 1

    printed = capsys.readouterr().err
    assert "Traceback (most recent call last)" in printed
    assert "HTTPStatusError" in printed
    assert "s3.example.org/bucket/7f0c/recording.mcap" in printed
    assert not any(secret in printed for secret in SECRETS)
