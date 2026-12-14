"""\
`klein mission readme` and the SDK function behind it, server mocked; see
`backend/tests/functional/mission-readme-file.test.ts` for the API itself
"""

from __future__ import annotations

from pathlib import Path
from typing import Any
from typing import Dict
from typing import Optional
from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest
from typer.testing import CliRunner

import kleinkram
import kleinkram.cli._mission
from kleinkram.api.deser import _parse_mission
from kleinkram.cli.app import app
from kleinkram.errors import AccessDenied
from kleinkram.errors import FileNotFound
from kleinkram.errors import MissionValidationError
from kleinkram.errors import NotSupportedByServer
from kleinkram.printing import mission_info_table
from tests.test_recording_dates import new_mission_json
from tests.test_recording_dates import rows
from tests.test_upload_plan import MISSION
from tests.test_upload_plan import remote_file

runner = CliRunner()


def response(status: int, json: Optional[Dict[str, Any]] = None) -> httpx.Response:
    return httpx.Response(status, json=json, request=httpx.Request("PUT", "http://test"))


@pytest.fixture
def client(monkeypatch, tmp_path) -> MagicMock:
    client = MagicMock()
    client.put.return_value = response(204)
    path = tmp_path / "report.pdf"
    path.write_bytes(b"%PDF-1.7")
    report = remote_file(Path(path))
    monkeypatch.setattr(kleinkram.cli._mission, "AuthenticatedClient", lambda: client)
    client.mission_lookups = []

    def get_mission(*_: Any, **kwargs: Any):
        client.mission_lookups.append(kwargs)
        return MISSION

    monkeypatch.setattr(kleinkram.cli._mission, "get_mission", get_mission)
    monkeypatch.setattr(kleinkram.cli._mission, "get_file", lambda *_, **__: report)
    client.report = report
    return client


def test_set_should_mark_the_file(client):
    result = runner.invoke(app, ["mission", "readme", "set", "run42", "report.pdf"])

    assert result.exit_code == 0
    client.put.assert_called_once_with(f"/missions/{MISSION.id}/readme-file", json={"fileUuid": str(client.report.id)})


@pytest.mark.parametrize(
    "args",
    [["set", "run42", "report.pdf", "-p", "survey"], ["unset", "run42", "-p", "survey"]],
)
def test_should_look_up_the_mission_strictly(client, args):
    # a mission named in two projects whose names share "survey" must not
    # resolve to whichever comes first
    result = runner.invoke(app, ["mission", "readme", *args])

    assert result.exit_code == 0
    assert client.mission_lookups == [{"strict": True}]


def test_unset_should_send_null(client):
    result = runner.invoke(app, ["mission", "readme", "unset", "run42"])

    assert result.exit_code == 0
    client.put.assert_called_once_with(f"/missions/{MISSION.id}/readme-file", json={"fileUuid": None})


def test_sdk_should_mark_and_unmark(client):
    mission_id, file_id = uuid4(), uuid4()

    kleinkram.set_mission_readme_file(mission_id, file_id, client=client)
    kleinkram.set_mission_readme_file(mission_id, None, client=client)

    assert [call.kwargs["json"] for call in client.put.call_args_list] == [
        {"fileUuid": str(file_id)},
        {"fileUuid": None},
    ]


@pytest.mark.parametrize(
    "resp, error",
    [
        (response(404, {"message": "The file is not in this mission"}), FileNotFound),
        (response(404, {"message": "Cannot PUT /missions/x/readme-file"}), NotSupportedByServer),
        (response(403, {"message": "Forbidden resource"}), AccessDenied),
        (response(400, {"message": "Only a Markdown file or a PDF can be the README"}), MissionValidationError),
        (response(500, {}), httpx.HTTPStatusError),
    ],
)
def test_errors(client, resp, error):
    client.put.return_value = resp
    with pytest.raises(error):
        kleinkram.set_mission_readme_file(uuid4(), uuid4(), client=client)


def test_mission_should_read_its_readme_file():
    file_id = uuid4()
    mission = _parse_mission({**new_mission_json(), "readmeFileUuid": str(file_id)})

    assert mission.readme_file_id == file_id
    assert rows(mission_info_table(mission)[0])["README file"] == str(file_id)


def test_if_no_file_is_marked_info_should_name_readme_md():
    mission = _parse_mission(new_mission_json())

    assert mission.readme_file_id is None
    assert rows(mission_info_table(mission)[0])["README file"] == "README.md"
