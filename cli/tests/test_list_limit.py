"""\
`-n/--limit` of the `list` commands and the paging behind it, server mocked;
see `backend/tests/triggers/trigger-list-paging.test.ts` for the trigger API
"""

from __future__ import annotations

import dataclasses
from datetime import datetime
from datetime import timezone
from typing import Any
from typing import Dict
from typing import List
from typing import Optional
from unittest.mock import MagicMock
from uuid import UUID
from uuid import uuid4

import httpx
import pytest
from typer.testing import CliRunner

import kleinkram.cli._project
import kleinkram.cli._templates
import kleinkram.core
from kleinkram.api.pagination import PAGE_SIZE
from kleinkram.api.pagination import Listing
from kleinkram.api.pagination import limited_request
from kleinkram.api.query import ProjectQuery
from kleinkram.api.routes import TRIGGER_MAX_TAKE
from kleinkram.api.routes import get_project_listing
from kleinkram.api.routes import get_trigger_listing
from kleinkram.cli._list_limit import DEFAULT_LIST_LIMIT
from kleinkram.cli.app import app
from kleinkram.config import get_shared_state
from kleinkram.models import ActionTemplate
from tests.test_upload_plan import PROJECT

runner = CliRunner()


@pytest.fixture(autouse=True)
def restore_shared_state():
    # the CLI callback sets the shared state of the whole process
    saved = dataclasses.replace(get_shared_state())
    yield
    for field in dataclasses.fields(saved):
        setattr(get_shared_state(), field.name, getattr(saved, field.name))


def paged_server(entries: List[Dict[str, Any]]) -> MagicMock:
    """a client whose GET answers like a paginated list endpoint"""

    def get(_endpoint: str, params: Optional[Dict[str, Any]] = None) -> httpx.Response:
        params = params or {}
        skip, take = int(params["skip"]), int(params["take"])
        body = {"data": entries[skip:][:take], "count": len(entries), "skip": skip, "take": take}
        return httpx.Response(200, json=body, request=httpx.Request("GET", "http://test"))

    client = MagicMock()
    client.get.side_effect = get
    return client


def test_limited_request_should_fetch_one_page_if_the_limit_is_small():
    client = paged_server([{"i": i} for i in range(1000)])

    listing = limited_request(client, "/things", limit=20)

    assert listing == Listing(entries=[{"i": i} for i in range(20)], total=1000)
    assert client.get.call_count == 1
    assert client.get.call_args.kwargs["params"]["take"] == 20


def test_limited_request_should_fetch_every_page_without_a_limit():
    client = paged_server([{"i": i} for i in range(300)])

    listing = limited_request(client, "/things", limit=None)

    assert [entry["i"] for entry in listing.entries] == list(range(300))
    assert listing.total == 300
    assert client.get.call_count == -(-300 // PAGE_SIZE)


def test_limited_request_should_stop_at_the_limit_across_pages():
    client = paged_server([{"i": i} for i in range(1000)])

    listing = limited_request(client, "/things", limit=PAGE_SIZE + 5)

    assert len(listing.entries) == PAGE_SIZE + 5
    assert listing.total == 1000


def test_project_listing_should_ask_for_the_newest_first():
    client = paged_server([])

    get_project_listing(client, ProjectQuery(), limit=5)

    params = client.get.call_args.kwargs["params"]
    assert params["sortBy"] == "createdAt"
    assert params["sortOrder"] == "desc"


def trigger_json(created_at: str = "2026-01-01T00:00:00.000Z") -> Dict[str, Any]:
    return {
        "uuid": str(uuid4()),
        "createdAt": created_at,
        "name": "nightly",
        "description": "",
        "missionUuid": str(uuid4()),
        "templateUuid": str(uuid4()),
        "templateName": "tpl",
        "creatorName": "someone",
        "creatorUuid": str(uuid4()),
        "type": "WEBHOOK",
        "config": {},
    }


def test_trigger_listing_should_take_the_total_from_the_header():
    client = MagicMock()
    client.get.return_value = httpx.Response(
        200,
        json=[trigger_json(), trigger_json()],
        headers={"X-Total-Count": "57"},
        request=httpx.Request("GET", "http://test"),
    )

    listing = get_trigger_listing(client, limit=2)

    assert len(listing.entries) == 2
    assert listing.total == 57
    assert client.get.call_args.kwargs["params"] == {"skip": 0, "take": 2}


def test_trigger_listing_should_page_if_the_limit_exceeds_the_largest_take():
    triggers = [trigger_json() for _ in range(TRIGGER_MAX_TAKE + 5)]

    def get(_endpoint: str, params: Dict[str, Any]) -> httpx.Response:
        assert params["take"] <= TRIGGER_MAX_TAKE
        page = triggers[params["skip"] :][: params["take"]]  # noqa: E203
        return httpx.Response(
            200,
            json=page,
            headers={"X-Total-Count": str(len(triggers))},
            request=httpx.Request("GET", "http://test"),
        )

    client = MagicMock()
    client.get.side_effect = get

    listing = get_trigger_listing(client, limit=TRIGGER_MAX_TAKE + 100)

    assert len(listing.entries) == TRIGGER_MAX_TAKE + 5
    assert listing.total == TRIGGER_MAX_TAKE + 5
    assert client.get.call_count == 2


def test_trigger_listing_should_cut_the_list_itself_if_the_server_does_not_page():
    client = MagicMock()
    client.get.return_value = httpx.Response(
        200, json=[trigger_json() for _ in range(5)], request=httpx.Request("GET", "http://test")
    )

    listing = get_trigger_listing(client, limit=2)

    assert len(listing.entries) == 2
    assert listing.total == 5


def test_trigger_listing_should_keep_the_newest_if_the_server_does_not_page():
    dates = ["2026-01-02T00:00:00.000Z", "2026-01-05T00:00:00.000Z", "2026-01-03T00:00:00.000Z"]
    triggers = [trigger_json(created_at=d) for d in dates]
    client = MagicMock()
    client.get.return_value = httpx.Response(200, json=triggers, request=httpx.Request("GET", "http://test"))

    listing = get_trigger_listing(client, limit=2)

    assert [t.uuid for t in listing.entries] == [UUID(triggers[1]["uuid"]), UUID(triggers[2]["uuid"])]


@pytest.fixture
def project_listing(monkeypatch) -> MagicMock:
    projects = [dataclasses.replace(PROJECT, id=uuid4(), name=f"proj{i}") for i in range(3)]
    listing = MagicMock(side_effect=lambda _client, _query, *, limit: Listing(entries=projects, total=50))
    monkeypatch.setattr(kleinkram.cli._project, "AuthenticatedClient", MagicMock)
    monkeypatch.setattr(kleinkram.cli._project, "get_project_listing", listing)
    return listing


def test_list_should_show_the_default_number_of_rows_and_a_footer(project_listing):
    result = runner.invoke(app, ["project", "list"])

    assert result.exit_code == 0
    assert project_listing.call_args.kwargs["limit"] == DEFAULT_LIST_LIMIT
    assert "proj0" in result.stdout
    assert "3 of 50 projects, newest first" in result.stderr


def test_list_should_fetch_everything_if_the_limit_is_0(project_listing):
    result = runner.invoke(app, ["project", "list", "-n", "0"])

    assert result.exit_code == 0
    assert project_listing.call_args.kwargs["limit"] is None


def test_list_should_print_every_id_without_a_footer_if_not_verbose(project_listing):
    result = runner.invoke(app, ["--no-verbose", "project", "list"])

    assert result.exit_code == 0
    assert project_listing.call_args.kwargs["limit"] is None
    assert len(result.stdout.splitlines()) == 3
    assert result.stderr == ""


def test_list_should_apply_an_explicit_limit_to_the_ids(project_listing):
    result = runner.invoke(app, ["--no-verbose", "project", "list", "--limit", "7"])

    assert result.exit_code == 0
    assert project_listing.call_args.kwargs["limit"] == 7


def test_list_should_reject_a_negative_limit(project_listing):
    result = runner.invoke(app, ["project", "list", "-n", "-1"])

    assert result.exit_code == 2
    project_listing.assert_not_called()


def test_template_list_should_show_the_newest_templates(monkeypatch):
    def template(name: str, day: int) -> ActionTemplate:
        return ActionTemplate(
            uuid=uuid4(),
            access_rights=0,
            command="",
            cpu_cores=1,
            cpu_memory_gb=1,
            description="",
            entrypoint="",
            gpu_memory_gb=0,
            image_name="img",
            max_runtime_minutes=1,
            created_at=datetime(2026, 1, day, tzinfo=timezone.utc),
            name=name,
            version="1",
        )

    # the server orders templates by name
    templates = [template("aaa-old", 1), template("bbb-new", 9), template("ccc-mid", 5)]
    monkeypatch.setattr(kleinkram.cli._templates, "AuthenticatedClient", MagicMock)
    monkeypatch.setattr(kleinkram.core, "list_templates", lambda _client, latest_only: templates)

    result = runner.invoke(app, ["--no-verbose", "template", "list", "-n", "1"])

    assert result.exit_code == 0
    assert result.stdout.split() == [str(templates[1].uuid)]
