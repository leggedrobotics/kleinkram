"""\
the `--sort`, `--recorded-after` and `--recorded-before` options of
`klein mission list` and `klein file list`
"""

from __future__ import annotations

from enum import Enum
from typing import Any
from typing import Dict
from typing import Optional
from typing import Tuple
from typing import Union

import typer

from kleinkram.api.routes import ListingOptions
from kleinkram.utils import parse_time_bound


class MissionSort(str, Enum):
    NAME = "name"
    RECORDED = "recorded"
    CREATED = "created"
    SIZE = "size"


class FileSort(str, Enum):
    NAME = "name"
    RECORDED = "recorded"
    UPLOADED = "uploaded"
    CREATED = "created"
    SIZE = "size"


# API sort key and whether it is descending: names A to Z, the newest and the
# largest first; entries without a recording time come last
MISSION_SORT_KEYS: Dict[MissionSort, Tuple[str, bool]] = {
    MissionSort.NAME: ("name", False),
    MissionSort.RECORDED: ("recordingStartDate", True),
    MissionSort.CREATED: ("createdAt", True),
    MissionSort.SIZE: ("size", True),
}
FILE_SORT_KEYS: Dict[FileSort, Tuple[str, bool]] = {
    FileSort.NAME: ("filename", False),
    FileSort.RECORDED: ("recordingStartDate", True),
    FileSort.UPLOADED: ("uploadedAt", True),
    FileSort.CREATED: ("createdAt", True),
    FileSort.SIZE: ("size", True),
}

SORT_HELP = "sort by this, names A to Z, everything else newest or largest first [default: group by project]"


def recorded_after_option() -> Any:
    return typer.Option(
        None,
        "--recorded-after",
        metavar="DATE|TIME",
        help="only entries recorded at or after this ISO time or the start of this UTC day, week, month or year",
    )


def recorded_before_option() -> Any:
    return typer.Option(
        None,
        "--recorded-before",
        metavar="DATE|TIME",
        help="only entries recorded at or before this ISO time or the end of this UTC day, week, month or year",
    )


def _time_bound(value: Optional[str], *, end: bool, option: str) -> Any:
    if value is None:
        return None
    try:
        return parse_time_bound(value, end=end)
    except ValueError as e:
        raise typer.BadParameter(str(e), param_hint=option) from e


def listing_options(
    sort: Optional[Union[MissionSort, FileSort]],
    recorded_after: Optional[str],
    recorded_before: Optional[str],
) -> ListingOptions:
    sort_by, descending = None, False
    if isinstance(sort, FileSort):
        sort_by, descending = FILE_SORT_KEYS[sort]
    elif isinstance(sort, MissionSort):
        sort_by, descending = MISSION_SORT_KEYS[sort]

    after = _time_bound(recorded_after, end=False, option="--recorded-after")
    before = _time_bound(recorded_before, end=True, option="--recorded-before")
    if after is not None and before is not None and after > before:
        raise typer.BadParameter("--recorded-after is later than --recorded-before")

    return ListingOptions(sort_by=sort_by, descending=descending, recorded_after=after, recorded_before=before)
