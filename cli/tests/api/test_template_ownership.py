from __future__ import annotations

from unittest.mock import MagicMock
from uuid import UUID
from uuid import uuid4

import pytest

import kleinkram.core
import kleinkram.errors
from kleinkram.api.deser import TemplateObject
from kleinkram.api.deser import _parse_action_template
from kleinkram.api.routes import _create_template
from kleinkram.models import TemplateOwner

PERSONAL = TemplateOwner(kind="GROUP", uuid=uuid4(), name="Ada", personal=True)
LAB = TemplateOwner(kind="GROUP", uuid=uuid4(), name="lab")
ROBOTICS = TemplateOwner(kind="PROJECT", uuid=uuid4(), name="Robotics")


def _owner_object(owner: TemplateOwner) -> dict:
    owner_object = {"kind": owner.kind, "uuid": str(owner.uuid), "name": owner.name}
    if owner.personal:
        owner_object["groupType"] = "PRIMARY"
    return owner_object


def _client_with_owner_options(*owners: TemplateOwner) -> MagicMock:
    client = MagicMock()
    response = MagicMock(status_code=200)
    response.json.return_value = {"owners": [_owner_object(owner) for owner in owners]}
    client.get.return_value = response
    return client


def _template_object(**extra) -> TemplateObject:
    return TemplateObject(
        {
            "uuid": str(uuid4()),
            "name": "template",
            "description": "a template",
            "accessRights": 0,
            "command": "",
            "cpuCores": 1,
            "cpuMemory": 1,
            "entrypoint": "",
            "gpuMemory": -1,
            "imageName": "ubuntu:latest",
            "maxRuntime": 1,
            "createdAt": "2024-01-01T00:00:00.000Z",
            "version": "1",
            **extra,
        }
    )


def test_resolve_template_owner_without_project_or_group_returns_the_personal_group():
    client = _client_with_owner_options(PERSONAL, LAB, ROBOTICS)
    assert kleinkram.core.resolve_template_owner(client) == PERSONAL


@pytest.mark.parametrize("wanted", ["Robotics", "id"])
def test_resolve_template_owner_finds_a_project_by_name_or_id(wanted):
    client = _client_with_owner_options(PERSONAL, LAB, ROBOTICS)
    project = str(ROBOTICS.uuid) if wanted == "id" else wanted
    assert kleinkram.core.resolve_template_owner(client, project=project) == ROBOTICS


def test_resolve_template_owner_keeps_a_group_uuid_that_is_not_version_4():
    # the affiliation group of the self-hosting example access config
    affiliation = TemplateOwner(kind="GROUP", uuid=UUID(int=0), name="affiliation")
    client = _client_with_owner_options(PERSONAL, affiliation)

    owner = kleinkram.core.resolve_template_owner(client, group="00000000-0000-0000-0000-000000000000")

    assert owner.uuid == UUID(int=0)


def test_resolve_template_owner_does_not_match_a_group_name_as_project():
    client = _client_with_owner_options(PERSONAL, LAB, ROBOTICS)
    with pytest.raises(kleinkram.errors.TemplateValidationError, match="Write access"):
        kleinkram.core.resolve_template_owner(client, project="lab")


def test_resolve_template_owner_rejects_a_project_and_a_group_together():
    client = _client_with_owner_options(PERSONAL, LAB, ROBOTICS)
    with pytest.raises(kleinkram.errors.TemplateValidationError, match="not both"):
        kleinkram.core.resolve_template_owner(client, project="Robotics", group="lab")


@pytest.mark.parametrize(
    ("owner", "key"),
    [(ROBOTICS, "ownerProjectUuid"), (LAB, "ownerGroupUuid")],
)
def test_create_template_sends_the_owner_by_kind(owner, key):
    client = MagicMock()
    client.post.return_value.json.return_value = {"uuid": str(uuid4())}

    _create_template(
        client,
        name="template",
        description="a template",
        docker_image="ubuntu:latest",
        cpu_cores=1,
        cpu_memory_gb=1,
        gpu_memory_gb=-1,
        max_runtime_minutes=60,
        owner=owner,
        visibility="EVERYONE",
    )

    _, kwargs = client.post.call_args
    assert kwargs["json"][key] == str(owner.uuid)
    assert kwargs["json"]["visibility"] == "EVERYONE"


def test_create_template_without_owner_or_visibility_leaves_them_to_the_server():
    client = MagicMock()
    client.post.return_value.json.return_value = {"uuid": str(uuid4())}

    _create_template(
        client,
        name="template",
        description="a template",
        docker_image="ubuntu:latest",
        cpu_cores=1,
        cpu_memory_gb=1,
        gpu_memory_gb=-1,
        max_runtime_minutes=60,
    )

    _, kwargs = client.post.call_args
    assert not {"ownerGroupUuid", "ownerProjectUuid", "visibility"} & set(kwargs["json"])


def test_change_template_visibility_rejects_unknown_values():
    with pytest.raises(kleinkram.errors.TemplateValidationError, match="owner, everyone"):
        kleinkram.core.change_template_visibility(MagicMock(), uuid4(), "public")


def test_parse_action_template_labels_the_owner():
    template = _parse_action_template(_template_object(owner=_owner_object(PERSONAL), visibility="OWNER"))
    assert template.owner == "Ada (personal)"
    assert template.visibility == "OWNER"


def test_parse_action_template_accepts_a_backend_without_ownership():
    template = _parse_action_template(_template_object())
    assert template.owner is None
    assert template.visibility is None


def test_parse_action_template_labels_a_project_owner_the_user_cannot_read():
    owner_object = {"kind": "PROJECT", "uuid": None, "name": None}
    template = _parse_action_template(_template_object(owner=owner_object, visibility="EVERYONE"))
    assert template.owner == "private project"
