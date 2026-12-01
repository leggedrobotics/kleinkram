"""\
`klein project readme` and the SDK functions behind it, server mocked; see
`backend/tests/functional/project-readme.test.ts` for the API itself
"""

from __future__ import annotations

from typing import Any
from typing import Dict
from typing import Optional
from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest
from typer.testing import CliRunner

import kleinkram
import kleinkram.cli._project
from kleinkram.cli.app import app
from kleinkram.errors import AccessDenied
from kleinkram.errors import NotSupportedByServer
from kleinkram.errors import ProjectNotFound
from kleinkram.errors import ProjectValidationError
from tests.test_upload_plan import PROJECT

runner = CliRunner()


def response(status: int, json: Optional[Dict[str, Any]] = None) -> httpx.Response:
    return httpx.Response(status, json=json, request=httpx.Request("GET", "http://test"))


@pytest.fixture
def client(monkeypatch) -> MagicMock:
    client = MagicMock()
    client.get.return_value = response(200, {"content": "# Hello\n", "version": 1})
    client.put.return_value = response(200, {})
    client.delete.return_value = response(200, {})
    monkeypatch.setattr(kleinkram.cli._project, "AuthenticatedClient", lambda: client)
    monkeypatch.setattr(kleinkram.cli._project, "get_project", lambda *_, **__: PROJECT)
    return client


def test_show_prints_raw_markdown_when_piped(client):
    result = runner.invoke(app, ["project", "readme", "show", "proj"])
    assert result.exit_code == 0
    assert result.stdout == "# Hello\n"


def test_show_fails_without_a_readme(client):
    client.get.return_value = response(200, {"content": None, "version": 0})
    result = runner.invoke(app, ["project", "readme", "show", "proj"])
    assert result.exit_code == 1
    assert result.stdout == ""


def test_set_from_file(client, tmp_path):
    path = tmp_path / "README.md"
    path.write_bytes("\ufeff# Grüezi\n".encode("utf-8"))
    result = runner.invoke(app, ["project", "readme", "set", "proj", str(path)])
    assert result.exit_code == 0
    client.put.assert_called_once_with(f"/projects/{PROJECT.id}/readme", json={"content": "# Grüezi\n"})


def test_set_from_stdin(client):
    result = runner.invoke(app, ["project", "readme", "set", "proj", "-"], input="# From stdin")
    assert result.exit_code == 0
    assert client.put.call_args.kwargs["json"] == {"content": "# From stdin"}


def test_set_rejects_what_is_not_text(client, tmp_path):
    path = tmp_path / "README.md"
    path.write_bytes(b"\xff\xfe\x00")
    result = runner.invoke(app, ["project", "readme", "set", "proj", str(path)])
    assert result.exit_code == 2
    assert runner.invoke(app, ["project", "readme", "set", "proj", str(tmp_path / "missing.md")]).exit_code == 2
    client.put.assert_not_called()


def test_delete_asks_first(client):
    assert runner.invoke(app, ["project", "readme", "delete", "proj"], input="n\n").exit_code != 0
    client.delete.assert_not_called()
    assert runner.invoke(app, ["project", "readme", "delete", "proj", "--yes"]).exit_code == 0
    client.delete.assert_called_once()


def test_sdk(client):
    project_id = uuid4()
    assert kleinkram.get_project_readme(project_id, client=client) == "# Hello\n"
    kleinkram.update_project_readme(project_id, "# New", client=client)
    assert client.put.call_args.kwargs["json"] == {"content": "# New"}
    kleinkram.delete_project_readme(project_id, client=client)
    client.delete.assert_called_once_with(f"/projects/{project_id}/readme")


@pytest.mark.parametrize("content", ["", "  \n", "x" * (256 * 1024 + 1)])
def test_invalid_content_never_reaches_the_server(client, content):
    with pytest.raises(ProjectValidationError):
        kleinkram.update_project_readme(uuid4(), content, client=client)
    client.put.assert_not_called()


@pytest.mark.parametrize(
    "resp, error",
    [
        (response(404, {"message": "Project not found"}), ProjectNotFound),
        (response(404, {"message": "Cannot GET /projects/x/readme"}), NotSupportedByServer),
        (response(403, {"message": "Forbidden resource"}), AccessDenied),
        (response(500, {}), httpx.HTTPStatusError),
    ],
)
def test_errors(client, resp, error):
    client.get.return_value = resp
    with pytest.raises(error):
        kleinkram.get_project_readme(uuid4(), client=client)
