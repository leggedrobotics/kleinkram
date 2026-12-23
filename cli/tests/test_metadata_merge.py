from __future__ import annotations

from datetime import datetime
from datetime import timezone
from unittest.mock import Mock
from uuid import UUID
from uuid import uuid4

import pytest

import kleinkram.api.routes
import kleinkram.core
from kleinkram.api.deser import _parse_metadata
from kleinkram.api.query import MissionQuery
from kleinkram.core import _get_metadata_map
from kleinkram.core import _merge_mission_metadata
from kleinkram.core import _metadata_value_to_payload
from kleinkram.core import _validate_metadata_value
from kleinkram.errors import InvalidMissionMetadata
from kleinkram.errors import MissionNotFound
from kleinkram.errors import MissionValidationError
from kleinkram.models import MetadataValue
from kleinkram.models import MetadataValueType
from kleinkram.models import Mission

MISSION_ID = UUID("11111111-1111-4111-8111-111111111111")
PROJECT_ID = UUID("22222222-2222-4222-8222-222222222222")

CPU_ID = UUID("33333333-3333-4333-8333-333333333333")
CPU_CORES_ID = UUID("44444444-4444-4444-8444-444444444444")
LEGACY_ID = UUID("55555555-5555-4555-8555-555555555555")


def _mission(metadata):
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    return Mission(
        id=MISSION_ID,
        name="mission",
        created_at=now,
        updated_at=now,
        project_id=PROJECT_ID,
        project_name="project",
        metadata=metadata,
    )


class _FakeResponse:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise AssertionError(f"unexpected status: {self.status_code}")

    def json(self):
        return self._payload


class _FakeProjectFieldsClient:
    """\
    stands in for the API's `GET /projects/:uuid/metadata-types`: every
    project owns its fields, so the same name can have another uuid and
    datatype in another project
    """

    def __init__(self, fields_by_project):
        self.fields_by_project = fields_by_project
        self.calls = []

    def get(self, url, params=None):
        self.calls.append(url)
        for project_id, fields in self.fields_by_project.items():
            if url == f"/projects/{project_id}/metadata-types":
                return _FakeResponse(fields)
        raise AssertionError(f"unexpected request: {url}")


CPU_TYPES = [
    {"uuid": str(CPU_CORES_ID), "name": "cpu_cores", "datatype": "NUMBER"},
    {"uuid": str(CPU_ID), "name": "cpu", "datatype": "STRING"},
]
OTHER_PROJECT_ID = UUID("66666666-6666-4666-8666-666666666666")
OTHER_CPU_ID = UUID("77777777-7777-4777-8777-777777777777")


def _client():
    return _FakeProjectFieldsClient(
        {PROJECT_ID: CPU_TYPES, OTHER_PROJECT_ID: [{"uuid": str(OTHER_CPU_ID), "name": "cpu", "datatype": "NUMBER"}]}
    )


def test_parse_metadata_falls_back_to_value_key():
    """`valueAsString` is a getter on the API DTO and is not serialized (#2360)."""
    parsed = _parse_metadata(
        [
            {"name": "operator", "datatype": "STRING", "value": "alice"},
            {"name": "distance", "datatype": "NUMBER", "value": 42.5},
            {"name": "indoors", "datatype": "BOOLEAN", "value": False},
        ]
    )

    assert parsed["operator"] == MetadataValue("alice", "STRING")
    assert parsed["distance"] == MetadataValue("42.5", "NUMBER")
    # not "False" — neither the API nor `parse_metadata_value` understands that
    assert parsed["indoors"] == MetadataValue("false", "BOOLEAN")


def test_parse_metadata_prefers_value_as_string_when_present():
    parsed = _parse_metadata([{"name": "operator", "datatype": "STRING", "valueAsString": "bob"}])
    assert parsed["operator"] == MetadataValue("bob", "STRING")


def test_parse_metadata_handles_missing_value():
    parsed = _parse_metadata([{"name": "operator", "datatype": "STRING"}])
    assert parsed["operator"] == MetadataValue("", "STRING")


def test_parse_metadata_keeps_the_metadata_type_id():
    parsed = _parse_metadata(
        [
            {"name": "cpu", "datatype": "STRING", "value": "amd", "type": {"uuid": str(CPU_ID)}},
            # the raw entity spells it `metadataType`
            {"name": "cpu_cores", "datatype": "NUMBER", "value": 8, "metadataType": {"uuid": str(CPU_CORES_ID)}},
            # and `tagType` on servers before the rename
            {"name": "legacy", "datatype": "STRING", "value": "x", "tagType": {"uuid": str(LEGACY_ID)}},
        ]
    )

    assert parsed["cpu"].type_id == CPU_ID
    assert parsed["cpu_cores"].type_id == CPU_CORES_ID
    assert parsed["legacy"].type_id == LEGACY_ID


def test_parse_metadata_without_a_type_id():
    parsed = _parse_metadata([{"name": "operator", "datatype": "STRING", "value": "alice"}])
    assert parsed["operator"].type_id is None


def test_metadata_value_to_payload_keeps_native_types():
    assert _metadata_value_to_payload(MetadataValue("alice", MetadataValueType.STRING)) == "alice"
    assert _metadata_value_to_payload(MetadataValue("http://x", MetadataValueType.LINK)) == "http://x"

    # sent as a float, not "42.5": the API parses number *strings* with
    # parseInt, which would truncate a value the caller never touched
    assert _metadata_value_to_payload(MetadataValue("42.5", MetadataValueType.NUMBER)) == 42.5

    assert _metadata_value_to_payload(MetadataValue("true", MetadataValueType.BOOLEAN)) is True
    assert _metadata_value_to_payload(MetadataValue("false", MetadataValueType.BOOLEAN)) is False


def test_get_metadata_map_resolves_names_in_the_project():
    client = _client()

    # exact names, no substring confusion between `cpu` and `cpu_cores`
    assert _get_metadata_map(client, PROJECT_ID, {"cpu": "amd", "cpu_cores": 8}) == {CPU_ID: "amd", CPU_CORES_ID: 8}
    # one request, whatever the number of names
    assert client.calls == [f"/projects/{PROJECT_ID}/metadata-types"]


def test_get_metadata_map_ignores_case():
    assert _get_metadata_map(_client(), PROJECT_ID, {"CPU": "amd"}) == {CPU_ID: "amd"}


def test_get_metadata_map_uses_the_projects_own_field():
    # `cpu` is a NUMBER in the other project, with another uuid
    assert _get_metadata_map(_client(), OTHER_PROJECT_ID, {"cpu": 4}) == {OTHER_CPU_ID: 4}
    with pytest.raises(InvalidMissionMetadata):
        _get_metadata_map(_client(), OTHER_PROJECT_ID, {"cpu": "amd"})


def test_get_metadata_map_lists_the_fields_on_an_unknown_name():
    with pytest.raises(InvalidMissionMetadata, match=r"not a metadata field of this project: cpu_count.*cpu, cpu_cores"):
        _get_metadata_map(_client(), PROJECT_ID, {"cpu_count": 8})


def test_get_metadata_map_without_metadata_makes_no_request():
    client = _client()
    assert _get_metadata_map(client, PROJECT_ID, {}) == {}
    assert client.calls == []


def test_merge_mission_metadata_keeps_untouched_fields(monkeypatch):
    operator_id = uuid4()
    distance_id = uuid4()
    indoors_id = uuid4()

    existing = {
        "operator": MetadataValue("alice", MetadataValueType.STRING, operator_id),
        "distance": MetadataValue("42.5", MetadataValueType.NUMBER, distance_id),
        "indoors": MetadataValue("true", MetadataValueType.BOOLEAN, indoors_id),
    }
    monkeypatch.setattr(kleinkram.api.routes, "get_mission", lambda client, query: _mission(existing))
    monkeypatch.setattr(
        kleinkram.core,
        "_get_project_metadata_fields",
        lambda client, project_id: {"operator": (operator_id, "STRING")},
    )

    merged = _merge_mission_metadata(None, MISSION_ID, {"operator": "bob"})

    assert merged == {operator_id: "bob", distance_id: 42.5, indoors_id: True}


def test_merge_mission_metadata_does_not_confuse_prefixed_names(monkeypatch):
    """`cpu` is carried over by uuid, not re-resolved by name."""
    existing = {
        "cpu": MetadataValue("amd", MetadataValueType.STRING, CPU_ID),
        "cpu_cores": MetadataValue("8", MetadataValueType.NUMBER, CPU_CORES_ID),
    }
    monkeypatch.setattr(kleinkram.api.routes, "get_mission", lambda client, query: _mission(existing))

    client = _client()

    # only `cpu_cores` is touched; `cpu` is carried over by uuid
    merged = _merge_mission_metadata(client, MISSION_ID, {"cpu_cores": "16"})

    assert merged == {CPU_CORES_ID: "16", CPU_ID: "amd"}


def test_merge_mission_metadata_adds_new_fields(monkeypatch):
    operator_id = uuid4()
    weather_id = uuid4()

    monkeypatch.setattr(
        kleinkram.api.routes,
        "get_mission",
        lambda client, query: _mission({"operator": MetadataValue("alice", MetadataValueType.STRING, operator_id)}),
    )
    monkeypatch.setattr(
        kleinkram.core,
        "_get_project_metadata_fields",
        lambda client, project_id: {"weather": (weather_id, "STRING")},
    )

    merged = _merge_mission_metadata(None, MISSION_ID, {"weather": "sunny"})

    assert merged == {operator_id: "alice", weather_id: "sunny"}


def test_merge_mission_metadata_on_empty_mission(monkeypatch):
    weather_id = uuid4()

    monkeypatch.setattr(kleinkram.api.routes, "get_mission", lambda client, query: _mission({}))
    monkeypatch.setattr(
        kleinkram.core,
        "_get_project_metadata_fields",
        lambda client, project_id: {"weather": (weather_id, "STRING")},
    )

    assert _merge_mission_metadata(None, MISSION_ID, {"weather": "sunny"}) == {weather_id: "sunny"}


def test_merge_mission_metadata_fails_when_a_field_cannot_be_resolved(monkeypatch):
    monkeypatch.setattr(
        kleinkram.api.routes,
        "get_mission",
        lambda client, query: _mission({"gone": MetadataValue("alice", MetadataValueType.STRING)}),
    )

    client = _client()
    with pytest.raises(InvalidMissionMetadata, match="cannot resolve"):
        _merge_mission_metadata(client, MISSION_ID, {})


def test_update_mission_sends_the_merged_set(monkeypatch):
    monkeypatch.setattr(
        kleinkram.api.routes,
        "get_mission",
        lambda client, query: _mission(
            {
                "cpu": MetadataValue("amd", MetadataValueType.STRING, CPU_ID),
                "cpu_cores": MetadataValue("8.5", MetadataValueType.NUMBER, CPU_CORES_ID),
            }
        ),
    )

    sent = {}
    monkeypatch.setattr(
        kleinkram.api.routes,
        "_update_mission",
        lambda client, mission_id, *, metadata: sent.update(metadata),
    )

    client = _client()
    kleinkram.core.update_mission(client=client, mission_id=MISSION_ID, metadata={"cpu": "intel"})

    # the untouched NUMBER is re-sent as a float, so the API's full replace
    # keeps it without running it through parseInt
    assert sent == {CPU_ID: "intel", CPU_CORES_ID: 8.5}


def test_validate_metadata_value_accepts_native_types():
    _validate_metadata_value(42.5, "NUMBER")
    _validate_metadata_value(42, "NUMBER")
    _validate_metadata_value("42.5", "NUMBER")
    _validate_metadata_value(True, "BOOLEAN")
    _validate_metadata_value(False, "BOOLEAN")
    _validate_metadata_value("true", "BOOLEAN")

    with pytest.raises(InvalidMissionMetadata):
        _validate_metadata_value("nope", "NUMBER")
    with pytest.raises(InvalidMissionMetadata):
        _validate_metadata_value("nope", "BOOLEAN")


@pytest.fixture
def create_mission_calls(monkeypatch):
    """stubs the server calls of `create_mission` and records the create request"""
    calls = []
    monkeypatch.setattr(kleinkram.core, "_validate_mission_name", lambda *_: None)
    monkeypatch.setattr(kleinkram.core, "_validate_mission_created", lambda *_: None)
    monkeypatch.setattr(kleinkram.core, "_get_metadata_map", lambda *_: {})

    def _create_mission(client, project_id, mission_name, **kwargs):
        calls.append(kwargs)
        return MISSION_ID

    monkeypatch.setattr(kleinkram.api.routes, "_create_mission", _create_mission)
    return calls


def test_create_mission_matches_required_metadata_ignoring_case(create_mission_calls):
    mission_id = kleinkram.core.create_mission(
        object(), PROJECT_ID, "run-1", required_metadata_types=["robot"], metadata={"Robot": "anymal"}
    )
    assert mission_id == MISSION_ID


def test_create_mission_reports_only_missing_fields_in_project_spelling(create_mission_calls):
    with pytest.raises(InvalidMissionMetadata) as exc:
        kleinkram.core.create_mission(
            object(), PROJECT_ID, "run-1", required_metadata_types=["robot", "Site"], metadata={"Robot": "anymal"}
        )
    assert "Site" in str(exc.value)
    assert "robot" not in str(exc.value).lower()
    assert create_mission_calls == []


def test_create_mission_refuses_missing_required_metadata(create_mission_calls):
    with pytest.raises(InvalidMissionMetadata):
        kleinkram.core.create_mission(object(), PROJECT_ID, "run-1", required_metadata_types=["robot"])
    assert create_mission_calls == []


def test_create_mission_can_ignore_missing_required_metadata(create_mission_calls):
    mission_id = kleinkram.core.create_mission(
        object(), PROJECT_ID, "run-1", required_metadata_types=["robot"], ignore_missing_metadata=True
    )
    assert mission_id == MISSION_ID
    assert create_mission_calls == [{"metadata": {}, "ignore_missing_metadata": True}]


@pytest.mark.parametrize("visible", [True, False], ids=["visible", "missing"])
def test_create_mission_checks_new_mission_by_id_without_creating_a_file(monkeypatch, visible):
    client = object()
    monkeypatch.setattr(kleinkram.core, "_validate_mission_name", lambda *_: None)
    monkeypatch.setattr(kleinkram.core, "_get_metadata_map", lambda *_: {})
    monkeypatch.setattr(kleinkram.api.routes, "_create_mission", Mock(return_value=MISSION_ID))
    error = None if visible else MissionNotFound(name="new mission")
    lookup = Mock(return_value=_mission({}), side_effect=error)
    monkeypatch.setattr(kleinkram.api.routes, "get_mission", lookup)
    upload = Mock(side_effect=AssertionError("mission validation must not upload a file"))
    delete = Mock(side_effect=AssertionError("mission validation must not delete a file"))
    monkeypatch.setattr(kleinkram.core, "upload", upload)
    monkeypatch.setattr(kleinkram.core, "delete_files", delete)

    if visible:
        assert kleinkram.core.create_mission(client, PROJECT_ID, "run-1") == MISSION_ID
    else:
        with pytest.raises(MissionValidationError, match="Mission validation failed") as failure:
            kleinkram.core.create_mission(client, PROJECT_ID, "run-1")
        assert failure.value.__cause__ is error

    lookup.assert_called_once_with(client, MissionQuery(ids=[MISSION_ID]))
    upload.assert_not_called()
    delete.assert_not_called()
