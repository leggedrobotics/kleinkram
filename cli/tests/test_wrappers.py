from __future__ import annotations

import warnings
from pathlib import Path
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

import kleinkram.api.routes
import kleinkram.core
import kleinkram.wrappers
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.wrappers import _args_to_file_query
from kleinkram.wrappers import _args_to_mission_query
from kleinkram.wrappers import _args_to_project_query


def test_args_to_project_query() -> None:
    assert _args_to_project_query() == ProjectQuery()
    assert _args_to_project_query(project_names=["test"]) == ProjectQuery(patterns=["test"])

    _id = uuid4()
    assert _args_to_project_query(project_ids=[_id]) == ProjectQuery(ids=[_id])
    assert _args_to_project_query(project_names=["test"], project_ids=[_id]) == ProjectQuery(patterns=["test"], ids=[_id])
    assert _args_to_project_query(project_ids=[str(_id)]) == ProjectQuery(ids=[_id])


def test_args_to_mission_query() -> None:
    assert _args_to_mission_query() == MissionQuery()
    assert _args_to_mission_query(mission_names=["test"]) == MissionQuery(patterns=["test"])

    _id = uuid4()
    assert _args_to_mission_query(mission_ids=[_id]) == MissionQuery(ids=[_id])
    assert _args_to_mission_query(mission_names=["test"], mission_ids=[_id]) == MissionQuery(patterns=["test"], ids=[_id])
    assert _args_to_mission_query(mission_ids=[str(_id)]) == MissionQuery(ids=[_id])

    assert _args_to_mission_query(project_names=["test"]) == MissionQuery(project_query=ProjectQuery(patterns=["test"]))
    assert _args_to_mission_query(project_ids=[_id]) == MissionQuery(project_query=ProjectQuery(ids=[_id]))


def test_args_to_file_query() -> None:
    assert _args_to_file_query() == FileQuery()
    assert _args_to_file_query(file_names=["test"]) == FileQuery(patterns=["test"])

    _id = uuid4()
    assert _args_to_file_query(file_ids=[_id]) == FileQuery(ids=[_id])
    assert _args_to_file_query(file_names=["test"], file_ids=[_id]) == FileQuery(patterns=["test"], ids=[_id])
    assert _args_to_file_query(file_ids=[str(_id)]) == FileQuery(ids=[_id])

    assert _args_to_file_query(mission_names=["test"]) == FileQuery(mission_query=MissionQuery(patterns=["test"]))
    assert _args_to_file_query(mission_ids=[_id]) == FileQuery(mission_query=MissionQuery(ids=[_id]))

    assert _args_to_file_query(project_names=["test"]) == FileQuery(
        mission_query=MissionQuery(project_query=ProjectQuery(patterns=["test"]))
    )
    assert _args_to_file_query(project_ids=[_id]) == FileQuery(
        mission_query=MissionQuery(project_query=ProjectQuery(ids=[_id]))
    )


def _record(monkeypatch, name: str) -> dict:
    """replaces `kleinkram.core.<name>` and returns the keyword arguments of its last call"""
    calls: dict = {}

    def _fake(**kwargs):
        calls.update(kwargs)
        return {}

    monkeypatch.setattr(kleinkram.core, name, _fake)
    return calls


def test_verify_accepts_paths_and_strings(monkeypatch, tmp_path: Path) -> None:
    calls = _record(monkeypatch, "verify")
    bag = tmp_path / "recording.bag"
    log = tmp_path / "notes.txt"
    kleinkram.verify(mission_id=uuid4(), files=[bag, str(log)], client=MagicMock())

    assert calls["file_paths"] == [bag, log]


@pytest.mark.parametrize("files", ["recording.bag", Path("recording.bag"), [42]])
def test_verify_rejects_invalid_file_sequences(monkeypatch, files) -> None:
    calls = _record(monkeypatch, "verify")
    with pytest.raises(TypeError):
        kleinkram.verify(mission_id=uuid4(), files=files, client=MagicMock())
    assert not calls


def test_verify_passes_check_options(monkeypatch) -> None:
    calls = _record(monkeypatch, "verify")
    kleinkram.wrappers.verify(mission_id=uuid4(), files=[], check_file_size=True, client=MagicMock())

    assert calls["skip_hash"] is None
    assert calls["check_file_hash"] is True
    assert calls["check_file_size"] is True


def test_verify_still_accepts_skip_hash(monkeypatch) -> None:
    calls = _record(monkeypatch, "verify")
    kleinkram.wrappers.verify(mission_id=uuid4(), files=[], skip_hash=True, client=MagicMock())

    assert calls["skip_hash"] is True


def _stub_verify_requests(monkeypatch) -> None:
    monkeypatch.setattr(kleinkram.api.routes, "get_mission", lambda *_, **__: None)
    monkeypatch.setattr(kleinkram.api.routes, "get_files", lambda *_, **__: [])


def test_verify_emits_no_deprecation_warning_without_skip_hash(monkeypatch) -> None:
    _stub_verify_requests(monkeypatch)
    with warnings.catch_warnings():
        warnings.simplefilter("error", DeprecationWarning)
        assert kleinkram.wrappers.verify(mission_id=uuid4(), files=[], client=MagicMock()) == {}


def test_verify_skip_hash_emits_deprecation_warning(monkeypatch) -> None:
    _stub_verify_requests(monkeypatch)
    with pytest.warns(DeprecationWarning, match="check_file_hash") as record:
        kleinkram.wrappers.verify(mission_id=uuid4(), files=[], skip_hash=True, client=MagicMock())

    (deprecation,) = [w for w in record if "check_file_hash" in str(w.message)]
    assert deprecation.filename == __file__


def test_update_project_can_rename(monkeypatch) -> None:
    calls = _record(monkeypatch, "update_project")
    project_id = uuid4()
    kleinkram.wrappers.update_project(project_id, new_name="renamed-project", client=MagicMock())

    assert calls["project_id"] == project_id
    assert calls["new_name"] == "renamed-project"
    assert calls["description"] is None
