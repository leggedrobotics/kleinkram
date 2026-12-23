"""\
a lookup that finds nothing names the missing part (project, mission or file),
suggests close names and the command listing what exists
"""

from __future__ import annotations

from datetime import datetime
from datetime import timezone
from types import SimpleNamespace
from unittest.mock import MagicMock
from unittest.mock import patch
from uuid import uuid4

import pytest

import kleinkram.api.routes
import kleinkram.cli._file
import kleinkram.cli._mission
import kleinkram.cli._not_found as not_found
import kleinkram.cli.app
import kleinkram.core
from kleinkram.api.pagination import Listing
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.api.query import file_not_found
from kleinkram.api.query import mission_not_found
from kleinkram.api.query import project_not_found
from kleinkram.cli._not_found import complete_not_found
from kleinkram.cli._not_found import render_not_found_line
from kleinkram.cli.app import app
from kleinkram.cli.error_handling import handle_not_found
from kleinkram.config import Config
from kleinkram.config import select_endpoint
from kleinkram.errors import AccessDenied
from kleinkram.errors import FileNotFound
from kleinkram.errors import HostNotFound
from kleinkram.errors import MissionNotFound
from kleinkram.errors import NoMatchingResources
from kleinkram.errors import ProjectNotFound
from kleinkram.errors import TemplateNotFound
from kleinkram.utils import close_matches

# what the fake server holds: project -> mission -> files
SERVER = {
    "project_000": {"run_01": ["f1.bag", "f2.bag"], "run_02": ["a.mcap"], "calib": []},
    "project_001": {"other": []},
}


def _matches(name, patterns, exact):
    return not patterns or any(p.lower() == name.lower() if exact else p.lower() in name.lower() for p in patterns)


def _items(level, query, exact):
    project_query = query if level == "project" else getattr(query, "project_query", None)
    if level == "file":
        project_query = query.mission_query.project_query
    for project, missions in SERVER.items():
        if not _matches(project, project_query.patterns, exact):
            continue
        if level == "project":
            yield SimpleNamespace(name=project)
            continue
        mission_query = query if level == "mission" else query.mission_query
        for mission, files in missions.items():
            if not _matches(mission, mission_query.patterns, exact):
                continue
            if level == "mission":
                yield SimpleNamespace(name=mission)
                continue
            for file in files:
                if _matches(file, query.patterns, exact):
                    yield SimpleNamespace(name=file)


@pytest.fixture
def server(monkeypatch):
    calls = []

    def lister(level):
        def fake(_client, query, max_entries=None, exact_match=False, **_):
            calls.append(level)
            return iter(list(_items(level, query, exact_match))[:max_entries])

        return fake

    monkeypatch.setattr(not_found, "get_projects", lister("project"))
    monkeypatch.setattr(not_found, "get_missions", lister("mission"))
    monkeypatch.setattr(not_found, "get_files", lister("file"))
    monkeypatch.setattr(kleinkram.api.routes, "get_missions", lister("mission"))
    return calls


def _complete(exc):
    return complete_not_found(exc, lambda: None)


def _file_query(file, mission="run_01", project="project_000"):
    return FileQuery(
        patterns=[file], mission_query=MissionQuery(patterns=[mission], project_query=ProjectQuery(patterns=[project]))
    )


def test_should_describe_a_lookup_without_the_query_repr():
    exc = file_not_found(_file_query("f1"))

    assert str(exc) == "No file 'f1' in mission 'run_01' in project 'project_000'."
    assert "Query(" not in str(exc)


def test_should_describe_a_lookup_by_id():
    file_id = uuid4()

    assert str(file_not_found(FileQuery(ids=[file_id]))) == f"No file with id {file_id}."


def test_if_the_project_is_missing_should_blame_the_project(server):
    completed = _complete(file_not_found(_file_query("f1", project="project_00x")))

    assert isinstance(completed, ProjectNotFound)
    assert str(completed) == "No project 'project_00x'."
    assert sorted(completed.suggestions) == ["project_000", "project_001"]
    assert completed.list_command == "klein project list"


def test_if_the_mission_is_missing_should_blame_the_mission(server):
    completed = _complete(file_not_found(_file_query("f1", mission="rnu_01")))

    assert isinstance(completed, MissionNotFound)
    assert str(completed) == "No mission 'rnu_01' in project 'project_000'."
    assert completed.suggestions == ["run_01"]
    assert completed.list_command == "klein mission list -p project_000"


def test_if_only_the_file_is_missing_should_suggest_files_of_the_mission(server):
    completed = _complete(file_not_found(_file_query("f3.bag")))

    assert isinstance(completed, FileNotFound)
    assert sorted(completed.suggestions) == ["f1.bag", "f2.bag"]
    assert completed.list_command == "klein file list -p project_000 -m run_01"


def test_should_quote_names_with_spaces_in_the_list_command(server):
    SERVER["my project"] = {}
    try:
        completed = _complete(
            mission_not_found(MissionQuery(patterns=["x"], project_query=ProjectQuery(patterns=["my project"])))
        )
    finally:
        del SERVER["my project"]

    assert completed.list_command == "klein mission list -p 'my project'"


def test_if_looked_up_by_id_should_not_list_names_to_suggest(server):
    completed = _complete(project_not_found(ProjectQuery(ids=[uuid4()])))

    assert completed.suggestions == []
    assert server == []


def test_if_the_name_is_a_pattern_should_not_suggest(server):
    completed = _complete(project_not_found(ProjectQuery(patterns=["proj*"])))

    assert completed.suggestions == []


def test_if_the_server_fails_should_show_the_error_as_raised():
    exc = mission_not_found(MissionQuery(patterns=["m1"], project_query=ProjectQuery(patterns=["p"])))

    def broken():
        raise RuntimeError("not logged in")

    assert complete_not_found(exc, broken) is exc
    assert exc.list_command == "klein mission list"


def test_should_keep_advice_only_for_the_part_the_command_named(server):
    exc = mission_not_found(MissionQuery(patterns=["m1"], project_query=ProjectQuery(patterns=["project_000"])))
    exc.advice = "Add `--create` to create it."
    assert _complete(exc).advice == exc.advice

    exc = mission_not_found(MissionQuery(patterns=["m1"], project_query=ProjectQuery(patterns=["nope"])))
    exc.advice = "Add `--create` to create it."
    assert _complete(exc).advice is None


def test_if_the_error_has_no_query_should_add_the_list_command_of_its_kind():
    completed = _complete(TemplateNotFound(name="'tmpl'", suggestions=["tmpl2"]))

    assert completed.list_command == "klein template list"
    assert render_not_found_line(completed) == "Error: No template 'tmpl'. Did you mean: tmpl2?"


def test_if_a_saved_server_is_missing_should_suggest_saved_names(tmp_path):
    config = Config.__new__(Config)
    config.endpoints = {"local": None, "rsl": None}
    config.env_override = None

    with pytest.raises(HostNotFound) as info:
        select_endpoint(config, "lokal", path=tmp_path / "config.json")

    assert isinstance(info.value, ValueError)
    assert info.value.suggestions == ["local"]


@pytest.mark.parametrize("verbose", [True, False])
def test_handle_not_found_should_show_the_missing_part_and_how_to_go_on(server, capsys, verbose):
    state = MagicMock(verbose=verbose, debug=False)
    with (
        patch("kleinkram.cli.error_handling.get_shared_state", return_value=state),
        patch("kleinkram.cli.error_handling.AuthenticatedClient", return_value=None),
    ):
        assert handle_not_found(file_not_found(_file_query("f1", mission="rnu_01"))) == 1

    out, err = capsys.readouterr()
    assert out == ""
    if verbose:
        assert "Mission Not Found" in err
        assert "No mission 'rnu_01' in project 'project_000'." in err
        assert "Did you mean: run_01" in err
        assert "All missions: klein mission list -p project_000" in err
    else:
        assert err == "Error: No mission 'rnu_01' in project 'project_000'. Did you mean: run_01?\n"


def test_handle_not_found_should_raise_in_debug_mode():
    state = MagicMock(verbose=True, debug=True)
    exc = TemplateNotFound(name="'x'")
    with patch("kleinkram.cli.error_handling.get_shared_state", return_value=state):
        with pytest.raises(TemplateNotFound):
            handle_not_found(exc)


@pytest.mark.parametrize(
    "message, error, summary",
    [
        ("The following Project patterns matched no accessible resources: p", ProjectNotFound, "No project 'p'."),
        (
            "The following Mission patterns matched no accessible resources: m",
            MissionNotFound,
            "No mission 'm' in project 'p'.",
        ),
    ],
)
def test_if_the_server_matches_no_project_or_mission_listing_should_raise_not_found(monkeypatch, message, error, summary):
    def answer_404(*_args, **_kwargs):
        raise NoMatchingResources(message)
        yield  # a generator, like the real one

    monkeypatch.setattr(kleinkram.api.routes, "paginated_request", answer_404)
    query = FileQuery(mission_query=MissionQuery(patterns=["m"], project_query=ProjectQuery(patterns=["p"])))

    with pytest.raises(error) as info:
        list(kleinkram.api.routes.get_files(None, query))

    assert str(info.value) == summary
    assert isinstance(info.value.__cause__, NoMatchingResources)


@pytest.mark.parametrize(
    "name, candidates, expected",
    [
        ("Urban Navigaton", ["Urban Navigation", "Highway Pilot"], ["Urban Navigation"]),
        ("robotcs", ["Robotics Manipulation", "Autonomous Driving"], ["Robotics Manipulation"]),
        ("locl", ["localhost:8003"], ["localhost:8003"]),
        ("xyz", ["Highway Pilot"], []),
    ],
)
def test_close_matches_should_find_typos_ignoring_case(name, candidates, expected):
    assert close_matches(name, candidates) == expected


@pytest.mark.parametrize(
    "message, error, summary",
    [
        (
            "The following Project patterns matched no accessible resources: typo",
            ProjectNotFound,
            "No project 'typo'.",
        ),
        (
            "The following Mission patterns matched no accessible resources: typo",
            MissionNotFound,
            "No mission 'typo' in project 'existing', 'typo'.",
        ),
    ],
)
def test_if_some_names_of_a_listing_exist_should_name_only_the_missing_ones(monkeypatch, message, error, summary):
    def answer_404(*_args, **_kwargs):
        raise NoMatchingResources(message)
        yield  # a generator, like the real one

    monkeypatch.setattr(kleinkram.api.routes, "paginated_request", answer_404)
    query = FileQuery(
        mission_query=MissionQuery(patterns=["existing", "typo"], project_query=ProjectQuery(patterns=["existing", "typo"]))
    )

    with pytest.raises(error) as info:
        list(kleinkram.api.routes.get_files(None, query))

    assert str(info.value) == summary


def test_resolve_template_should_stop_listing_at_the_first_match(monkeypatch):
    wanted = SimpleNamespace(name="extract", uuid=uuid4())
    listed = []

    def templates(_client):
        for template in [wanted, SimpleNamespace(name="other", uuid=uuid4())]:
            listed.append(template.name)
            yield template

    monkeypatch.setattr(kleinkram.api.routes, "get_templates", templates)

    assert kleinkram.core.resolve_template(None, "extract") == wanted.uuid
    assert listed == ["extract"]


def test_if_no_template_has_the_name_should_suggest_close_ones(monkeypatch):
    monkeypatch.setattr(
        kleinkram.api.routes, "get_templates", lambda _client: iter([SimpleNamespace(name="extract", uuid=uuid4())])
    )

    with pytest.raises(TemplateNotFound) as info:
        kleinkram.core.resolve_template(None, "extrct")

    assert info.value.suggestions == ["extract"]


@pytest.fixture
def listing_server(server, monkeypatch, tmp_path):
    """\
    `server` behind the listings of `klein mission list` and `klein file list`:
    the file endpoint answers names or ids matching nothing with a 404, the
    mission endpoint with an empty list; logged in with an API key, so the project
    listing answers 401
    """

    def project_listing_refused(*_args, **_kwargs):
        raise AccessDenied("Not authenticated. API keys are not valid on this endpoint.")

    def limited_request(_client, endpoint, params=None, limit=None, exact_match=False):
        if endpoint == kleinkram.api.routes.FILE_ENDPOINT:
            # the fake server holds no ids, and checks them before the names
            for kind, ids in [("Project", params.get("projectUuids")), ("Mission", params.get("missionUuids"))]:
                if ids:
                    raise NoMatchingResources(
                        f"The following {kind} UUIDs do not exist or you do not have access: {', '.join(ids)}"
                    )
            projects = params.get("projectPatterns", [])
            missions = params.get("missionPatterns", [])
            for kind, patterns, names in [
                ("Project", projects, list(SERVER)),
                ("Mission", missions, [m for p in SERVER.values() for m in p]),
            ]:
                missing = [p for p in patterns if not any(p.lower() in n.lower() for n in names)]
                if missing:
                    raise NoMatchingResources(
                        f"The following {kind} patterns matched no accessible resources: {', '.join(missing)}"
                    )
        return Listing(entries=[], total=0)

    monkeypatch.setattr(kleinkram.api.routes, "limited_request", limited_request)
    monkeypatch.setattr(kleinkram.api.routes, "get_projects", project_listing_refused)
    for module in (kleinkram.cli._mission, kleinkram.cli._file):
        monkeypatch.setattr(module, "AuthenticatedClient", MagicMock)
    monkeypatch.setattr("kleinkram.cli.error_handling.AuthenticatedClient", MagicMock)
    monkeypatch.setattr(kleinkram.cli.app, "check_version_compatibility", lambda: None)
    monkeypatch.setattr(kleinkram.cli.app, "check_config_compatibility", lambda: True)
    monkeypatch.setattr(kleinkram.cli.app, "LOG_DIR", tmp_path)
    return server


@pytest.mark.parametrize(
    "args, error",
    [
        (["mission", "list", "-p", "project_00x"], "Error: No project 'project_00x'. Did you mean: project_000, project_001?"),
        (
            ["mission", "list", "-p", "project_000", "rnu_01"],
            "Error: No mission 'rnu_01' in project 'project_000'. Did you mean: run_01?",
        ),
        (["file", "list", "-p", "project_00x"], "Error: No project 'project_00x'. Did you mean: project_000, project_001?"),
        (
            ["file", "list", "-p", "project_000", "-m", "rnu_01"],
            "Error: No mission 'rnu_01' in project 'project_000'. Did you mean: run_01?",
        ),
    ],
)
def test_if_a_list_command_names_an_unknown_project_or_mission_should_suggest_close_names(listing_server, capsys, args, error):
    # called like `klein` itself, through the error handlers the test runner skips
    with pytest.raises(SystemExit) as info:
        app(["--no-verbose", *args], prog_name="klein", standalone_mode=False)

    assert info.value.code == 1
    assert capsys.readouterr().err == error + "\n"


UNKNOWN_UUID = "0b9e5c1e-7f43-4c56-9d2a-3f8e1b6a4c27"


@pytest.mark.parametrize(
    "args, error",
    [
        (["mission", "list", "-p", UNKNOWN_UUID], f"Error: No project with id {UNKNOWN_UUID}."),
        (["mission", "list", "-p", UNKNOWN_UUID, "run_01"], f"Error: No project with id {UNKNOWN_UUID}."),
        (["file", "list", "-p", UNKNOWN_UUID], f"Error: No project with id {UNKNOWN_UUID}."),
        (
            ["file", "list", "-p", "project_000", "-m", UNKNOWN_UUID],
            f"Error: No mission with id {UNKNOWN_UUID} in project 'project_000'.",
        ),
    ],
)
def test_if_a_list_command_names_an_unknown_project_or_mission_id_should_name_the_id(listing_server, capsys, args, error):
    with pytest.raises(SystemExit) as info:
        app(["--no-verbose", *args], prog_name="klein", standalone_mode=False)

    assert info.value.code == 1
    assert capsys.readouterr().err == error + "\n"


def test_if_some_ids_of_a_listing_exist_should_name_only_the_missing_ones(monkeypatch):
    known, unknown = uuid4(), uuid4()

    def answer_404(*_args, **_kwargs):
        raise NoMatchingResources(f"The following Project UUIDs do not exist or you do not have access: {unknown}")
        yield  # a generator, like the real one

    monkeypatch.setattr(kleinkram.api.routes, "paginated_request", answer_404)
    query = FileQuery(mission_query=MissionQuery(project_query=ProjectQuery(ids=[known, unknown])))

    with pytest.raises(ProjectNotFound) as info:
        list(kleinkram.api.routes.get_files(None, query))

    assert str(info.value) == f"No project with id {unknown}."


def test_if_one_of_several_projects_is_unknown_an_empty_mission_listing_should_name_it(monkeypatch):
    # the known project has missions, all outside the recording time range
    known, unknown = uuid4(), uuid4()

    def limited_request(_client, endpoint, params=None, limit=None):
        if endpoint == kleinkram.api.routes.FILE_ENDPOINT:
            raise NoMatchingResources(f"The following Project UUIDs do not exist or you do not have access: {unknown}")
        in_range = "startDate" not in params
        return Listing(entries=[{"uuid": str(uuid4()), "name": "run"}] if in_range else [], total=int(in_range))

    monkeypatch.setattr(kleinkram.api.routes, "limited_request", limited_request)
    options = kleinkram.api.routes.ListingOptions(recorded_after=datetime(2030, 1, 1, tzinfo=timezone.utc))
    query = MissionQuery(project_query=ProjectQuery(ids=[known, unknown]))

    with pytest.raises(ProjectNotFound) as info:
        kleinkram.api.routes.get_mission_listing(None, query, limit=None, options=options)

    assert str(info.value) == f"No project with id {unknown}."


@pytest.mark.parametrize("names", [["-p", "calib_project"], ["-p", "project_000", "calib"]])
def test_if_the_names_exist_an_empty_mission_listing_should_stay_empty(listing_server, names):
    # an empty project, or missions outside a recording time range
    SERVER["calib_project"] = {}
    query = MissionQuery(patterns=names[2:], project_query=ProjectQuery(patterns=[names[1]]))
    try:
        listing = kleinkram.api.routes.get_mission_listing(None, query, limit=None)
    finally:
        del SERVER["calib_project"]

    assert listing.entries == []


@pytest.mark.parametrize(
    "message, error, summary",
    [
        (
            "The following Project patterns matched no accessible resources: typo1, typo2",
            ProjectNotFound,
            "No project 'typo1', 'typo2'.",
        ),
        (
            "The following Mission patterns matched no accessible resources: typo1, typo2",
            MissionNotFound,
            "No mission 'typo1', 'typo2' in project 'existing', 'typo1', 'typo2'.",
        ),
    ],
)
def test_if_the_404_carries_a_request_id_should_name_the_missing_ones_and_keep_the_id(monkeypatch, message, error, summary):
    request_id = "4bf92f3577b34da6a3ce929d0e0e4736"

    def answer_404(*_args, **_kwargs):
        raise NoMatchingResources(message, request_id=request_id)
        yield  # a generator, like the real one

    monkeypatch.setattr(kleinkram.api.routes, "paginated_request", answer_404)
    names = ["existing", "typo1", "typo2"]
    query = FileQuery(mission_query=MissionQuery(patterns=names, project_query=ProjectQuery(patterns=names)))

    with pytest.raises(error) as info:
        list(kleinkram.api.routes.get_files(None, query))

    assert info.value.raw_message() == summary
    assert info.value.request_id == request_id
