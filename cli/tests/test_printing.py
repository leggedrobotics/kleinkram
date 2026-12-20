from __future__ import annotations

import datetime
from uuid import UUID

import pytest
from rich.console import Console
from rich.table import Table

from kleinkram.models import File
from kleinkram.models import FileState
from kleinkram.models import MetadataValue
from kleinkram.models import MetadataValueType
from kleinkram.printing import FILES_HIDE_ORDER
from kleinkram.printing import _add_placeholder_row
from kleinkram.printing import files_to_table
from kleinkram.printing import fit_table
from kleinkram.printing import format_bytes
from kleinkram.printing import parse_metadata_value


def test_format_bytes():
    assert format_bytes(0) == "0 B"
    assert format_bytes(1) == "1 B"
    assert format_bytes(999) == "999 B"
    assert format_bytes(1000) == "1.00 KB"
    assert format_bytes(1001) == "1.00 KB"
    assert format_bytes(2000) == "2.00 KB"
    assert format_bytes(10**6) == "1.00 MB"
    assert format_bytes(10**9) == "1.00 GB"
    assert format_bytes(10**12) == "1.00 TB"
    assert format_bytes(10**15) == "1.00 PB"


@pytest.mark.parametrize(
    "size, expected",
    [(999_994, "999.99 KB"), (999_999, "1.00 MB"), (999_999_000_000, "1.00 TB")],
)
def test_format_bytes_takes_the_next_unit_when_the_value_rounds_to_1000(size, expected):
    assert format_bytes(size) == expected


def test_add_placeholder_row():
    table = Table("foo", "bar")
    _add_placeholder_row(table, skipped=1)

    assert table.row_count == 1
    assert table.columns[0]._cells[-1] == "... (1 more)"
    assert table.columns[1]._cells[-1] == "..."


def test_parse_metadata_value():
    mv = MetadataValue(type_=MetadataValueType.STRING, value="foo")
    assert parse_metadata_value(mv) == "foo"
    mv = MetadataValue(type_=MetadataValueType.LINK, value="foo")
    assert parse_metadata_value(mv) == "foo"
    mv = MetadataValue(type_=MetadataValueType.LOCATION, value="foo")
    assert parse_metadata_value(mv) == "foo"
    mv = MetadataValue(type_=MetadataValueType.NUMBER, value="1")
    assert parse_metadata_value(mv) == 1.0
    mv = MetadataValue(type_=MetadataValueType.BOOLEAN, value="true")
    assert parse_metadata_value(mv) is True  # noqa
    mv = MetadataValue(type_=MetadataValueType.BOOLEAN, value="false")
    assert parse_metadata_value(mv) is False  # noqa
    mv = MetadataValue(type_=MetadataValueType.DATE, value="2021-01-01")
    assert parse_metadata_value(mv) == datetime.date(2021, 1, 1)
    mv = MetadataValue(type_=MetadataValueType.DATE, value="2021-01-01T00:00:00Z")
    assert parse_metadata_value(mv) == datetime.date(2021, 1, 1)


@pytest.mark.skip
def test_projects_to_table(): ...


@pytest.mark.skip
def test_missions_to_table(): ...


@pytest.mark.skip
def test_files_to_table(): ...


@pytest.mark.skip
def test_mission_info_table(): ...


@pytest.mark.skip
def test_project_info_table(): ...


FILE_IDS = [
    UUID("6633c6e4-9d18-4128-8d74-29d5f499c35c"),
    UUID("25ccf8aa-4af1-40ab-bd7c-18d0e214b337"),
]


def _files() -> list[File]:
    moment = datetime.datetime(2025, 3, 1, 12, tzinfo=datetime.timezone.utc)
    return [
        File(
            id=file_id,
            name=f"anymal_d_lidar_sensors_{index}.mcap",
            hash="",
            size=1_200_000_000,
            type_="MCAP",
            date=moment,
            created_at=moment,
            updated_at=moment,
            mission_id=UUID(int=1),
            mission_name="2025-03-01_hoenggerberg_run1",
            project_id=UUID(int=2),
            project_name="anymal-d-field-tests",
            categories=["lidar"],
            state=FileState.ERROR if index else FileState.OK,
            recording_start=moment,
            recording_end=moment + datetime.timedelta(minutes=14),
        )
        for index, file_id in enumerate(FILE_IDS)
    ]


def _render(width: int) -> tuple[str, list[str]]:
    console = Console(width=width, record=True, file=open("/dev/null", "w"))
    renderable, hidden = fit_table(files_to_table(_files()), width, hide_order=FILES_HIDE_ORDER)
    console.print(renderable)
    return console.export_text(), hidden


@pytest.mark.parametrize("width", [200, 120, 80, 60, 50, 45, 40])
def test_fit_table_prints_every_file_id_whole(width):
    text, _ = _render(width)
    for file_id in FILE_IDS:
        assert str(file_id) in text
    assert all(len(line) <= width for line in text.splitlines())


def test_fit_table_hides_no_column_if_the_table_fits():
    _, hidden = _render(200)
    assert hidden == []


def test_fit_table_hides_the_least_needed_columns_first():
    _, hidden = _render(100)
    assert hidden
    assert hidden == list(FILES_HIDE_ORDER[: len(hidden)])


def test_fit_table_prints_records_if_no_column_is_left_to_hide():
    text, hidden = _render(50)
    assert hidden == []
    assert "files 1/2" in text
    assert "categories" in text


def test_fit_table_puts_record_values_below_their_headers_if_they_do_not_fit_beside_them():
    text, _ = _render(45)
    lines = [line.rstrip() for line in text.splitlines()]
    assert lines[lines.index("id") + 1] == str(FILE_IDS[0])
