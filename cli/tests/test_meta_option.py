"""\
`--meta KEY=VALUE` of `klein mission create`, `klein mission update` and
`klein upload`, alone and merged over `--metadata FILE`
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

import pytest
from typer.testing import CliRunner

import kleinkram.cli._mission
import kleinkram.cli._upload
import kleinkram.core
from kleinkram.utils import merge_metadata
from kleinkram.utils import parse_metadata_args
from tests.test_upload_plan import MISSION
from tests.test_upload_plan import PROJECT

runner = CliRunner()


def test_parse_metadata_args_should_split_at_the_first_equals_sign():
    assert parse_metadata_args(["experiment_date=2023-02-12", "link=https://x.org/?a=b", "note="]) == {
        "experiment_date": "2023-02-12",
        "link": "https://x.org/?a=b",
        "note": "",
    }


def test_parse_metadata_args_should_let_a_later_value_win_ignoring_case():
    assert parse_metadata_args(["Robot=a", "robot=b"]) == {"robot": "b"}


@pytest.mark.parametrize("arg", ["robot", "=anymal", "  =x"])
def test_parse_metadata_args_should_reject_an_arg_without_key_or_value(arg):
    with pytest.raises(ValueError):
        parse_metadata_args([arg])


def test_merge_metadata_should_override_keys_ignoring_case():
    merged = merge_metadata({"Robot": "a", "site": "Zurich"}, {"robot": "b"})

    assert merged == {"site": "Zurich", "robot": "b"}


@pytest.fixture
def metadata_file(tmp_path: Path) -> Path:
    path = tmp_path / "metadata.yaml"
    path.write_text("robot: anymal\nexperiment_date: 2023-01-01\n")
    return path


@pytest.fixture
def mission_cli(monkeypatch):
    monkeypatch.setattr(kleinkram.cli._mission, "AuthenticatedClient", MagicMock)
    monkeypatch.setattr(kleinkram.cli._mission, "get_project", MagicMock(return_value=PROJECT))
    monkeypatch.setattr(kleinkram.cli._mission, "get_mission", MagicMock(return_value=MISSION))
    monkeypatch.setattr(kleinkram.cli._mission, "print_mission_info", MagicMock())
    create = MagicMock(return_value=MISSION.id)
    update = MagicMock()
    monkeypatch.setattr(kleinkram.core, "create_mission", create)
    monkeypatch.setattr(kleinkram.core, "update_mission", update)
    return create, update


def test_mission_create_should_take_meta_alone(mission_cli):
    create, _ = mission_cli

    result = runner.invoke(
        kleinkram.cli.app.app,
        ["mission", "create", "run42", "-p", "proj", "--meta", "robot=anymal", "-M", "experiment_date=2023-02-12"],
    )

    assert result.exit_code == 0, result.output
    assert create.call_args.kwargs["metadata"] == {"robot": "anymal", "experiment_date": "2023-02-12"}


def test_mission_create_should_merge_meta_over_the_metadata_file(mission_cli, metadata_file):
    create, _ = mission_cli

    result = runner.invoke(
        kleinkram.cli.app.app,
        ["mission", "create", "run42", "-p", "proj", "--metadata", str(metadata_file), "-M", "experiment_date=2023-02-12"],
    )

    assert result.exit_code == 0, result.output
    assert create.call_args.kwargs["metadata"] == {"robot": "anymal", "experiment_date": "2023-02-12"}


def test_mission_update_should_take_meta(mission_cli):
    _, update = mission_cli

    result = runner.invoke(kleinkram.cli.app.app, ["mission", "update", "run42", "-p", "proj", "-M", "robot=b"])

    assert result.exit_code == 0, result.output
    assert update.call_args.kwargs["metadata"] == {"robot": "b"}


def test_mission_update_should_need_metadata_or_meta(mission_cli):
    _, update = mission_cli

    result = runner.invoke(kleinkram.cli.app.app, ["mission", "update", "run42", "-p", "proj"])

    assert result.exit_code == 2
    update.assert_not_called()


def test_mission_create_should_reject_meta_without_a_value(mission_cli):
    create, _ = mission_cli

    result = runner.invoke(kleinkram.cli.app.app, ["mission", "create", "run42", "-p", "proj", "--meta", "robot"])

    assert result.exit_code == 2
    create.assert_not_called()


def test_upload_should_pass_meta_for_the_mission_it_creates(monkeypatch, tmp_path, metadata_file):
    data = tmp_path / "run_0.mcap"
    data.write_bytes(b"x")
    plan = MagicMock()
    monkeypatch.setattr(kleinkram.cli._upload, "AuthenticatedClient", MagicMock)
    monkeypatch.setattr(kleinkram.core, "plan_upload", plan)
    monkeypatch.setattr(kleinkram.cli._upload, "print_upload_plan", MagicMock())

    result = runner.invoke(
        kleinkram.cli.app.app,
        [
            "upload",
            "-p",
            "proj",
            "-m",
            "run42",
            "--create",
            "--dry-run",
            "--metadata",
            str(metadata_file),
            "--meta",
            "Robot=b",
            str(data),
        ],
    )

    assert result.exit_code == 0, result.output
    assert plan.call_args.kwargs["metadata"] == {"experiment_date": "2023-01-01", "Robot": "b"}
