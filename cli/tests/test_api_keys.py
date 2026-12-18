"""\
`klein key` and the SDK functions behind it, server mocked; see
`backend/tests/auth/personal-api-keys.test.ts` for the API itself
"""

from __future__ import annotations

from datetime import datetime
from datetime import timezone
from typing import Any
from typing import Dict
from typing import Optional
from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest
from typer.testing import CliRunner

import kleinkram.cli._keys
from kleinkram.api_keys import Permission
from kleinkram.api_keys import create_api_key
from kleinkram.api_keys import expiry_in_days
from kleinkram.api_keys import parse_api_key
from kleinkram.cli.app import app

runner = CliRunner()

PROJECT_ID = uuid4()
MISSION_ID = uuid4()


def key_json(**overrides: Any) -> Dict[str, Any]:
    data: Dict[str, Any] = {
        "uuid": str(uuid4()),
        "name": "lab pc",
        "displayHint": "kkp_…a1b2",
        "allProjects": False,
        "projects": [{"uuid": str(PROJECT_ID), "name": "forest"}],
        "missions": [{"uuid": str(MISSION_ID), "name": "run_04", "projectUuid": str(PROJECT_ID), "projectName": "gravel"}],
        "rights": 10,
        "status": "active",
        "createdAt": "2026-12-10T08:00:00.000Z",
        "expiresAt": "2027-01-09T22:59:59.000Z",
        "revokedAt": None,
        "lastUsedAt": None,
        "lastUsedIp": None,
        "lastUsedClient": None,
    }
    data.update(overrides)
    return data


def response(status: int, json: Optional[Dict[str, Any]] = None) -> httpx.Response:
    return httpx.Response(status, json=json, request=httpx.Request("GET", "http://test"))


@pytest.fixture
def client(monkeypatch) -> MagicMock:
    client = MagicMock()
    client.get.return_value = response(200, {"data": [key_json()], "count": 1, "skip": 0, "take": 100})
    client.post.return_value = response(201, {"key": "kkp_secret", "apiKey": key_json()})
    client.delete.return_value = response(200, {"success": True})
    monkeypatch.setattr(kleinkram.cli._keys, "_signed_in_client", lambda: client)
    monkeypatch.setattr(kleinkram.cli._keys, "_resolve_project", lambda _client, _project: PROJECT_ID)
    monkeypatch.setattr(kleinkram.cli._keys, "_resolve_mission", lambda _client, _mission: MISSION_ID)
    return client


def test_parse_api_key_describes_what_the_key_reaches():
    key = parse_api_key(key_json())
    assert key.permission is Permission.CREATE
    assert key.access == "forest, gravel/run_04"
    assert key.summary == "Create · forest, gravel/run_04 · expires 2027-01-09"


def test_parse_api_key_names_all_projects():
    assert parse_api_key(key_json(allProjects=True, projects=[], missions=[])).access == "All projects"


def test_expiry_in_days_rejects_more_than_a_year():
    now = datetime(2026, 12, 10, tzinfo=timezone.utc)
    assert expiry_in_days(365, now=now) == datetime(2027, 12, 10, tzinfo=timezone.utc)
    with pytest.raises(ValueError):
        expiry_in_days(366, now=now)
    with pytest.raises(ValueError):
        expiry_in_days(0, now=now)


def test_create_api_key_needs_exactly_one_kind_of_scope():
    expires = datetime(2027, 1, 1, tzinfo=timezone.utc)
    with pytest.raises(ValueError):
        create_api_key(MagicMock(), name="x", expires_at=expires, permission=Permission.READ)
    with pytest.raises(ValueError):
        create_api_key(
            MagicMock(),
            name="x",
            expires_at=expires,
            permission=Permission.READ,
            all_projects=True,
            project_ids=[PROJECT_ID],
        )


def test_create_prints_only_the_key_on_stdout(client):
    result = runner.invoke(
        app,
        ["key", "create", "lab pc", "-p", "forest", "-m", "gravel/run_04", "--permission", "create"],
    )
    assert result.exit_code == 0, result.output
    assert result.stdout == "kkp_secret\n"
    payload = client.post.call_args.kwargs["json"]
    assert payload["rights"] == 10
    assert payload["projectUuids"] == [str(PROJECT_ID)]
    assert payload["missionUuids"] == [str(MISSION_ID)]
    assert payload["allProjects"] is False


def test_create_without_scope_is_refused(client):
    result = runner.invoke(app, ["key", "create", "lab pc"])
    assert result.exit_code == 2
    client.post.assert_not_called()


def test_create_with_an_unknown_permission_is_refused(client):
    result = runner.invoke(app, ["key", "create", "lab pc", "--all-projects", "--permission", "admin"])
    assert result.exit_code == 2
    client.post.assert_not_called()


def test_revoke_by_name(client):
    key = key_json()
    client.get.return_value = response(200, {"data": [key], "count": 1, "skip": 0, "take": 100})
    result = runner.invoke(app, ["key", "revoke", "lab pc", "--yes"])
    assert result.exit_code == 0, result.output
    client.delete.assert_called_once_with(f"/api-keys/{key['uuid']}")


def test_revoke_refuses_an_ambiguous_name(client):
    keys = [key_json(), key_json()]
    client.get.return_value = response(200, {"data": keys, "count": 2, "skip": 0, "take": 100})
    result = runner.invoke(app, ["key", "revoke", "lab pc", "--yes"])
    assert result.exit_code == 2
    client.delete.assert_not_called()
