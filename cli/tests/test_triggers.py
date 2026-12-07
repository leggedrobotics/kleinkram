from __future__ import annotations

from secrets import token_hex
from uuid import uuid4

import pytest

import kleinkram.core
import kleinkram.errors
from kleinkram.models import ActionCompletedConfig
from kleinkram.models import CompletionState
from kleinkram.models import FileConfig
from kleinkram.models import FileTriggerEvent
from kleinkram.models import TimeConfig
from kleinkram.models import TriggerType
from kleinkram.models import WebhookConfig
from kleinkram.wrappers import create_trigger
from kleinkram.wrappers import delete_trigger
from kleinkram.wrappers import get_trigger
from kleinkram.wrappers import list_triggers
from kleinkram.wrappers import update_trigger

# needs the testing stack, runs only with --run-e2e
pytestmark = pytest.mark.e2e


@pytest.mark.slow
def test_trigger_crud_file(empty_mission, action_template):
    trigger_name = f"trig-{token_hex(6)}"
    config = FileConfig(
        patterns=("*.bag", "data/*.csv"),
        event=(FileTriggerEvent.UPLOAD, FileTriggerEvent.DELETE),
    )

    # 1. Create
    trigger_uuid = create_trigger(
        trigger_name=trigger_name,
        description="Test FILE trigger",
        template_uuid=action_template.uuid,
        mission_uuid=empty_mission.id,
        type_=TriggerType.FILE,
        config=config,
    )
    assert trigger_uuid is not None

    # 2. List & Verify Details
    triggers = list_triggers(mission_uuid=empty_mission.id)
    assert len(triggers) == 1
    trigger = triggers[0]
    assert trigger.uuid == trigger_uuid
    assert trigger.name == trigger_name
    assert trigger.description == "Test FILE trigger"
    assert trigger.type == TriggerType.FILE
    print(trigger.config)
    assert trigger.config.patterns == ("*.bag", "data/*.csv")
    assert trigger.config.event == (FileTriggerEvent.UPLOAD, FileTriggerEvent.DELETE)

    # Verify via get_trigger
    trigger_detail = get_trigger(trigger_uuid)
    assert trigger_detail.uuid == trigger_uuid
    assert trigger_detail.name == trigger_name

    # 3. Update
    new_name = f"trig-upd-{token_hex(4)}"
    new_config = FileConfig(patterns=("*.bin",), event=(FileTriggerEvent.UPLOAD,))
    update_trigger(
        trigger_uuid=trigger_uuid,
        trigger_name=new_name,
        description="Updated description",
        type_=TriggerType.FILE,
        config=new_config,
    )

    # Verify Updates
    triggers_updated = list_triggers(mission_uuid=empty_mission.id)
    assert len(triggers_updated) == 1
    updated = triggers_updated[0]
    assert updated.name == new_name
    assert updated.description == "Updated description"
    assert updated.config.patterns == ("*.bin",)

    # 4. Delete
    delete_trigger(trigger_uuid)
    assert len(list_triggers(mission_uuid=empty_mission.id)) == 0


@pytest.mark.slow
def test_trigger_crud_time(empty_mission, action_template):
    trigger_name = f"trig-{token_hex(6)}"
    config = TimeConfig(cron="*/5 * * * *")

    # 1. Create
    trigger_uuid = create_trigger(
        trigger_name=trigger_name,
        template_uuid=action_template.uuid,
        mission_uuid=empty_mission.id,
        type_=TriggerType.TIME,
        config=config,
    )

    # 2. List & Verify Details
    triggers = list_triggers(mission_uuid=empty_mission.id)
    assert len(triggers) == 1
    assert triggers[0].type == TriggerType.TIME
    assert triggers[0].config.cron == "*/5 * * * *"

    # 3. Update
    new_name = f"trig-time-upd-{token_hex(4)}"
    new_config = TimeConfig(cron="0 0 * * *")
    update_trigger(
        trigger_uuid=trigger_uuid,
        trigger_name=new_name,
        description="Updated time trigger desc",
        type_=TriggerType.TIME,
        config=new_config,
    )

    # Verify Updates
    triggers_updated = list_triggers(mission_uuid=empty_mission.id)
    assert len(triggers_updated) == 1
    updated = triggers_updated[0]
    assert updated.name == new_name
    assert updated.description == "Updated time trigger desc"
    assert updated.config.cron == "0 0 * * *"

    # 4. Delete
    delete_trigger(trigger_uuid)
    assert len(list_triggers(mission_uuid=empty_mission.id)) == 0


@pytest.mark.slow
def test_trigger_crud_action_completed(empty_mission, action_template):
    trigger_name = f"trig-{token_hex(6)}"
    config = ActionCompletedConfig(upstream_template_uuid=action_template.uuid)

    trigger_uuid = create_trigger(
        trigger_name=trigger_name,
        template_uuid=action_template.uuid,
        mission_uuid=empty_mission.id,
        type_=TriggerType.ACTION_COMPLETED,
        config=config,
    )

    trigger = get_trigger(trigger_uuid)
    assert trigger.type == TriggerType.ACTION_COMPLETED
    assert trigger.config == ActionCompletedConfig(upstream_template_uuid=action_template.uuid, states=(CompletionState.DONE,))

    update_trigger(
        trigger_uuid=trigger_uuid,
        type_=TriggerType.ACTION_COMPLETED,
        config=ActionCompletedConfig(
            upstream_template_uuid=action_template.uuid,
            states=(CompletionState.FAILED, CompletionState.DONE),
        ),
    )
    # the server keeps the states in a fixed order
    assert get_trigger(trigger_uuid).config.states == (CompletionState.DONE, CompletionState.FAILED)

    delete_trigger(trigger_uuid)
    assert len(list_triggers(mission_uuid=empty_mission.id)) == 0


@pytest.mark.slow
def test_trigger_crud_webhook(empty_mission, action_template):
    trigger_name = f"trig-{token_hex(6)}"
    config = WebhookConfig()

    # 1. Create
    trigger_uuid = create_trigger(
        trigger_name=trigger_name,
        template_uuid=action_template.uuid,
        mission_uuid=empty_mission.id,
        type_=TriggerType.WEBHOOK,
        config=config,
    )

    # 2. List & Verify Details
    triggers = list_triggers(mission_uuid=empty_mission.id)
    assert len(triggers) == 1
    assert triggers[0].type == TriggerType.WEBHOOK

    # 3. Update
    new_name = f"trig-web-upd-{token_hex(4)}"
    update_trigger(
        trigger_uuid=trigger_uuid,
        trigger_name=new_name,
        description="Updated webhook trigger desc",
        type_=TriggerType.WEBHOOK,
        config=WebhookConfig(),
    )

    # Verify Updates
    triggers_updated = list_triggers(mission_uuid=empty_mission.id)
    assert len(triggers_updated) == 1
    updated = triggers_updated[0]
    assert updated.name == new_name
    assert updated.description == "Updated webhook trigger desc"

    # 4. Delete
    delete_trigger(trigger_uuid)
    assert len(list_triggers(mission_uuid=empty_mission.id)) == 0


@pytest.mark.slow
@pytest.mark.parametrize(
    "invalid_name",
    [
        "ab",  # Too short (< 3 chars)
        "t" * 101,  # Too long (> 100 chars)
        "trigger name with spaces",  # Invalid characters
        "trigger_name_trailing ",  # Trailing whitespace
    ],
)
def test_trigger_validation_invalid_name(empty_mission, action_template, invalid_name):
    config = WebhookConfig()

    with pytest.raises(kleinkram.errors.TriggerValidationError):
        create_trigger(
            trigger_name=invalid_name,
            template_uuid=action_template.uuid,
            mission_uuid=empty_mission.id,
            type_=TriggerType.WEBHOOK,
            config=config,
        )


@pytest.mark.slow
def test_trigger_validation_duplicate_name(empty_mission, action_template):
    trigger_name = f"trig-{token_hex(6)}"
    config = WebhookConfig()

    # Create first trigger
    trig_uuid1 = create_trigger(
        trigger_name=trigger_name,
        template_uuid=action_template.uuid,
        mission_uuid=empty_mission.id,
        type_=TriggerType.WEBHOOK,
        config=config,
    )

    # Attempt to create second trigger with same name
    with pytest.raises(kleinkram.errors.TriggerValidationError):
        create_trigger(
            trigger_name=trigger_name,
            template_uuid=action_template.uuid,
            mission_uuid=empty_mission.id,
            type_=TriggerType.WEBHOOK,
            config=config,
        )

    delete_trigger(trig_uuid1)


@pytest.mark.slow
def test_trigger_validation_invalid_entities(empty_mission, action_template):
    # Non-existent template UUID
    with pytest.raises(kleinkram.errors.TriggerValidationError):
        create_trigger(
            trigger_name="valid-name",
            template_uuid=uuid4(),
            mission_uuid=empty_mission.id,
            type_=TriggerType.WEBHOOK,
            config=WebhookConfig(),
        )

    # Non-existent mission UUID
    with pytest.raises(kleinkram.errors.TriggerValidationError):
        create_trigger(
            trigger_name="valid-name",
            template_uuid=action_template.uuid,
            mission_uuid=uuid4(),
            type_=TriggerType.WEBHOOK,
            config=WebhookConfig(),
        )


@pytest.mark.slow
def test_trigger_validation_mismatched_config(empty_mission, action_template):
    # FILE trigger type with TimeConfig
    with pytest.raises(kleinkram.errors.TriggerValidationError):
        create_trigger(
            trigger_name="test-mismatch",
            template_uuid=action_template.uuid,
            mission_uuid=empty_mission.id,
            type_=TriggerType.FILE,
            config=TimeConfig(cron="* * * * *"),
        )
