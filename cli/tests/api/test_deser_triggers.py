from __future__ import annotations

from uuid import uuid4

from kleinkram.api.deser import _parse_action_trigger
from kleinkram.api.routes import _trigger_config_payload
from kleinkram.models import ActionCompletedConfig
from kleinkram.models import CompletionState
from kleinkram.models import FileConfig
from kleinkram.models import TriggerType


def _trigger_object(type_: str, config: dict) -> dict:
    return {
        "uuid": str(uuid4()),
        "name": "after-convert",
        "description": "",
        "missionUuid": str(uuid4()),
        "templateUuid": str(uuid4()),
        "templateName": "report",
        "type": type_,
        "config": config,
        "creatorName": "Test User",
        "creatorUuid": str(uuid4()),
    }


def test_action_completed_config_survives_a_round_trip() -> None:
    config = ActionCompletedConfig(upstream_template_uuid=uuid4(), states=(CompletionState.DONE, CompletionState.FAILED))

    trigger = _parse_action_trigger(_trigger_object("ACTION_COMPLETED", _trigger_config_payload(config)))

    assert trigger.type is TriggerType.ACTION_COMPLETED
    assert trigger.config == config


def test_action_completed_payload_uses_the_api_keys() -> None:
    upstream = uuid4()

    payload = _trigger_config_payload(ActionCompletedConfig(upstream_template_uuid=upstream))

    assert payload == {"upstreamTemplateUuid": str(upstream), "states": ["DONE"]}


def test_file_payload_is_unchanged() -> None:
    payload = _trigger_config_payload(FileConfig(patterns=("*.bag",)))

    assert payload == {"patterns": ("*.bag",), "event": ()}
