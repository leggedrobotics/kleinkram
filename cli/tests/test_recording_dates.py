"""\
recording, upload and creation times of files and missions: reading them from
servers with and without the fields, and printing them
"""

from __future__ import annotations

import dataclasses
import json
from datetime import datetime
from datetime import timezone
from typing import Any
from typing import Dict
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from rich.console import Console
from typer.testing import CliRunner

import kleinkram.cli._file
import kleinkram.cli._mission
from kleinkram.api.deser import _parse_file
from kleinkram.api.deser import _parse_mission
from kleinkram.api.pagination import Listing
from kleinkram.api.query import MissionQuery
from kleinkram.api.routes import ListingOptions
from kleinkram.api.routes import get_mission_listing
from kleinkram.cli.app import app
from kleinkram.config import get_shared_state
from kleinkram.printing import file_info_table
from kleinkram.printing import files_to_table
from kleinkram.printing import format_duration
from kleinkram.printing import format_recorded
from kleinkram.printing import format_timestamp
from kleinkram.printing import mission_info_table
from kleinkram.printing import missions_to_table
from kleinkram.printing import print_file_info
from kleinkram.printing import print_mission_info
from kleinkram.utils import parse_time_bound
from tests.test_list_limit import paged_server

runner = CliRunner()

PROJECT = {"uuid": str(uuid4()), "name": "proj"}


def old_file_json() -> Dict[str, Any]:
    """a file as servers without upload times and durations send it"""
    return {
        "uuid": str(uuid4()),
        "filename": "run_0.mcap",
        "date": "2024-03-14T08:12:04.000Z",
        "createdAt": "2024-05-01T10:00:00.000Z",
        "updatedAt": "2024-05-01T10:00:00.000Z",
        "state": "OK",
        "size": 1000,
        "hash": "abc",
        "type": "MCAP",
        "mission": {"uuid": str(uuid4()), "name": "run42", "project": PROJECT},
    }


def new_file_json() -> Dict[str, Any]:
    return {
        **old_file_json(),
        "recordingStartDate": "2024-03-14T08:12:04.000Z",
        "recordingEndDate": "2024-03-14T09:45:00.000Z",
        "durationSeconds": 5576,
        "uploadedAt": "2024-06-02T11:00:00.000Z",
    }


def old_mission_json() -> Dict[str, Any]:
    return {
        "uuid": str(uuid4()),
        "name": "run42",
        "createdAt": "2024-05-01T10:00:00.000Z",
        "updatedAt": "2024-05-01T10:00:00.000Z",
        "metadata": [
            {
                "name": "experiment_date",
                "datatype": "DATE",
                "value": "2023-02-12T00:00:00.000Z",
                "type": {"uuid": str(uuid4())},
            }
        ],
        "filesCount": 2,
        "size": 2000,
        "project": PROJECT,
    }


def new_mission_json() -> Dict[str, Any]:
    mission = old_mission_json()
    mission["metadata"][0]["value"] = "2023-02-12"
    return {
        **mission,
        "recordingStartDate": "2023-07-02T09:12:00.000Z",
        "recordingEndDate": "2023-07-04T17:40:00.000Z",
    }


def utc(*args: int) -> datetime:
    return datetime(*args, tzinfo=timezone.utc)


def rows(table: Any) -> Dict[str, str]:
    """the cells of a key-value table as text"""
    return {str(k): str(v) for k, v in zip(table.columns[0]._cells, table.columns[1]._cells)}


def render(table: Any) -> str:
    console = Console(width=300, record=True)
    console.print(table)
    return console.export_text()


@pytest.fixture(autouse=True)
def restore_shared_state():
    saved = dataclasses.replace(get_shared_state())
    yield
    for field in dataclasses.fields(saved):
        setattr(get_shared_state(), field.name, getattr(saved, field.name))


# --------------------------------------------------------------------------
# reading
# --------------------------------------------------------------------------


def test_file_from_an_older_server_should_have_no_recording_time_and_the_creation_as_upload():
    file = _parse_file(old_file_json())

    assert file.recording_start is None
    assert file.recording_end is None
    assert file.duration_seconds is None
    assert file.uploaded_at == utc(2024, 5, 1, 10)
    assert file.date == utc(2024, 3, 14, 8, 12, 4)


def test_file_should_read_recording_and_upload_times():
    file = _parse_file(new_file_json())

    assert file.recording_start == utc(2024, 3, 14, 8, 12, 4)
    assert file.recording_end == utc(2024, 3, 14, 9, 45)
    assert file.duration_seconds == 5576.0
    assert file.uploaded_at == utc(2024, 6, 2, 11)
    assert file.created_at == utc(2024, 5, 1, 10)


def test_file_without_a_recording_time_should_read_null_as_none():
    raw = {**new_file_json(), "recordingStartDate": None, "recordingEndDate": None, "durationSeconds": 12.5}

    file = _parse_file(raw)

    assert file.recording_start is None
    assert file.duration_seconds == 12.5


def test_file_without_the_deprecated_date_should_fall_back_to_the_recording_start():
    raw = new_file_json()
    del raw["date"]

    assert _parse_file(raw).date == utc(2024, 3, 14, 8, 12, 4)


def test_mission_from_an_older_server_should_have_no_recording_range():
    mission = _parse_mission(old_mission_json())

    assert mission.recording_start is None
    assert mission.recording_end is None


def test_mission_should_read_its_recording_range():
    mission = _parse_mission(new_mission_json())

    assert mission.recording_start == utc(2023, 7, 2, 9, 12)
    assert mission.recording_end == utc(2023, 7, 4, 17, 40)


@pytest.mark.parametrize("make", [old_mission_json, new_mission_json])
def test_date_metadata_should_read_as_the_date_alone(make):
    mission = _parse_mission(make())

    assert mission.metadata["experiment_date"].value == "2023-02-12"


def test_date_metadata_should_keep_the_entered_day_of_an_older_server_timestamp():
    raw = old_mission_json()
    raw["metadata"][0]["value"] = "2023-02-11T23:00:00.000Z"

    assert _parse_mission(raw).metadata["experiment_date"].value == "2023-02-11"


# --------------------------------------------------------------------------
# printing
# --------------------------------------------------------------------------


def test_format_timestamp_should_print_utc_to_the_second():
    moment = datetime.fromisoformat("2024-03-14T09:12:04.531+01:00")

    assert format_timestamp(moment) == "2024-03-14T08:12:04Z"
    assert format_timestamp(None) == "–"


@pytest.mark.parametrize(
    "start, end, expected",
    [
        (utc(2024, 3, 14, 8, 12), utc(2024, 3, 14, 10, 45), "2024-03-14 08:12Z"),
        (utc(2024, 3, 14, 8, 12), None, "2024-03-14 08:12Z"),
        (utc(2023, 7, 2, 9, 12), utc(2023, 7, 4, 17, 40), "2023-07-02..07-04"),
        (utc(2023, 12, 31, 22), utc(2024, 1, 1, 2), "2023-12-31..2024-01-01"),
        (None, None, "–"),
    ],
)
def test_format_recorded(start, end, expected):
    assert format_recorded(start, end) == expected


@pytest.mark.parametrize(
    "seconds, expected",
    [(None, "–"), (0.812, "0.812s"), (12.5, "12.5s"), (5576, "1h 32m 56s"), (3600, "1h 0m 0s"), (90061, "1d 1h 1m 1s")],
)
def test_format_duration(seconds, expected):
    assert format_duration(seconds) == expected


def test_file_info_should_list_recording_upload_and_creation_times():
    info = rows(file_info_table(_parse_file(new_file_json())))

    assert info["recorded start"] == "2024-03-14T08:12:04Z"
    assert info["recorded end"] == "2024-03-14T09:45:00Z"
    assert info["duration"] == "1h 32m 56s"
    assert info["uploaded"] == "2024-06-02T11:00:00Z"
    assert info["created"] == "2024-05-01T10:00:00Z"
    assert "date" not in info


def test_file_info_from_an_older_server_should_show_unknown_recording_times():
    info = rows(file_info_table(_parse_file(old_file_json())))

    assert info["recorded start"] == "–"
    assert info["duration"] == "–"


def test_file_info_json_should_keep_the_deprecated_date(capsys):
    print_file_info(_parse_file(new_file_json()), pprint=False)

    data = json.loads(capsys.readouterr().out)
    assert data["date"] == "2024-03-14T08:12:04+00:00"
    assert data["recording_start"] == "2024-03-14T08:12:04+00:00"
    assert data["uploaded_at"] == "2024-06-02T11:00:00+00:00"
    assert data["duration_seconds"] == 5576.0


def test_mission_info_should_show_the_recording_range_and_dates_without_time():
    info_table, metadata_table = mission_info_table(_parse_mission(new_mission_json()))
    info = rows(info_table)

    assert info["recorded start"] == "2023-07-02T09:12:00Z"
    assert info["recorded end"] == "2023-07-04T17:40:00Z"
    assert rows(metadata_table) == {"experiment_date": "2023-02-12"}


def test_mission_info_json_should_have_null_for_an_unknown_recording_range(capsys):
    print_mission_info(_parse_mission(old_mission_json()), pprint=False)

    data = json.loads(capsys.readouterr().out)
    assert data["recording_start"] is None
    assert data["metadata"]["experiment_date"]["value"] == "2023-02-12"


def test_list_tables_should_have_a_recorded_column():
    missions = render(missions_to_table([_parse_mission(new_mission_json())]))
    files = render(files_to_table([_parse_file(new_file_json()), _parse_file(old_file_json())]))

    assert "recorded" in missions and "2023-07-02..07-04" in missions
    assert "recorded" in files and "2024-03-14 08:12Z" in files and "–" in files


def test_tables_should_keep_the_server_order_if_sorted():
    files = [_parse_file(new_file_json()) for _ in range(2)]
    files = [dataclasses.replace(files[0], name="b.mcap"), dataclasses.replace(files[1], name="a.mcap")]

    text = render(files_to_table(files, server_order=True))

    assert text.index("b.mcap") < text.index("a.mcap")


# --------------------------------------------------------------------------
# --recorded-after, --recorded-before, --sort
# --------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["2024-03-14", "20240314", "2024-074", "2024074", "2024-W11-4", "2024W114"])
def test_a_date_should_cover_the_whole_utc_day(value):
    assert parse_time_bound(value, end=False) == utc(2024, 3, 14)
    assert parse_time_bound(value, end=True) == utc(2024, 3, 14, 23, 59, 59, 999999)


@pytest.mark.parametrize(
    "value, first, last",
    [
        ("2024", (2024, 1, 1), (2024, 12, 31)),
        ("2024-02", (2024, 2, 1), (2024, 2, 29)),
        ("2024-03", (2024, 3, 1), (2024, 3, 31)),
        ("2024-W11", (2024, 3, 11), (2024, 3, 17)),
        ("2020W53", (2020, 12, 28), (2021, 1, 3)),
    ],
)
def test_a_recording_period_includes_its_first_and_last_instants(value, first, last):
    assert parse_time_bound(value, end=False) == utc(*first)
    assert parse_time_bound(value, end=True) == utc(*last, 23, 59, 59, 999999)


def test_a_time_should_keep_its_offset_and_default_to_utc():
    assert parse_time_bound("20240314T000000Z", end=True) == utc(2024, 3, 14)
    assert parse_time_bound("2024-03-14T10:00+01:00", end=False) == utc(2024, 3, 14, 9)
    assert parse_time_bound("2024-03-14T10:00Z", end=True) == utc(2024, 3, 14, 10)
    assert parse_time_bound("2024-03-14T10:00", end=False) == utc(2024, 3, 14, 10)


def test_a_bound_that_is_no_date_should_be_rejected():
    with pytest.raises(ValueError):
        parse_time_bound("last tuesday", end=False)


def test_listing_should_send_the_range_and_sort_to_the_api():
    client = paged_server([])
    options = ListingOptions(
        sort_by="recordingStartDate",
        descending=True,
        recorded_after=utc(2024, 3, 14),
        recorded_before=parse_time_bound("2024-03-14", end=True),
    )

    get_mission_listing(client, MissionQuery(), limit=5, options=options)

    params = client.get.call_args.kwargs["params"]
    assert params["sortBy"] == "recordingStartDate"
    assert params["sortOrder"] == "desc"
    assert params["startDate"] == "2024-03-14T00:00:00.000Z"
    assert params["endDate"] == "2024-03-14T23:59:59.999Z"
    assert params["dateField"] == "recorded"


def test_listing_without_options_should_ask_for_the_newest_first_and_no_range():
    client = paged_server([])

    get_mission_listing(client, MissionQuery(), limit=5)

    params = client.get.call_args.kwargs["params"]
    assert params["sortBy"] == "createdAt"
    assert "startDate" not in params and "dateField" not in params


@pytest.fixture
def mission_listing(monkeypatch) -> MagicMock:
    listing = MagicMock(return_value=Listing(entries=[], total=0))
    monkeypatch.setattr(kleinkram.cli._mission, "AuthenticatedClient", MagicMock)
    monkeypatch.setattr(kleinkram.cli._mission, "get_mission_listing", listing)
    return listing


@pytest.fixture
def file_listing(monkeypatch) -> MagicMock:
    listing = MagicMock(return_value=Listing(entries=[], total=0))
    monkeypatch.setattr(kleinkram.cli._file, "AuthenticatedClient", MagicMock)
    monkeypatch.setattr(kleinkram.cli._file, "get_file_listing", listing)
    return listing


def test_mission_list_should_pass_range_and_sort(mission_listing):
    result = runner.invoke(
        app,
        ["mission", "list", "--sort", "recorded", "--recorded-after", "2024-03-01", "--recorded-before", "2024-03-14"],
    )

    assert result.exit_code == 0, result.output
    options = mission_listing.call_args.kwargs["options"]
    assert options == ListingOptions(
        sort_by="recordingStartDate",
        descending=True,
        recorded_after=utc(2024, 3, 1),
        recorded_before=datetime(2024, 3, 14, 23, 59, 59, 999999, tzinfo=timezone.utc),
    )


def test_file_list_should_sort_by_upload_time(file_listing):
    result = runner.invoke(app, ["file", "list", "--sort", "uploaded"])

    assert result.exit_code == 0, result.output
    options = file_listing.call_args.kwargs["options"]
    assert (options.sort_by, options.descending) == ("uploadedAt", True)


def test_mission_list_should_not_sort_by_upload_time(mission_listing):
    result = runner.invoke(app, ["mission", "list", "--sort", "uploaded"])

    assert result.exit_code == 2
    mission_listing.assert_not_called()


@pytest.mark.parametrize(
    "args",
    [
        ["--recorded-after", "yesterday"],
        ["--recorded-after", "2024-03-15", "--recorded-before", "2024-03-14"],
    ],
)
def test_file_list_should_reject_a_bad_range(file_listing, args):
    result = runner.invoke(app, ["file", "list", *args])

    assert result.exit_code == 2
    file_listing.assert_not_called()
