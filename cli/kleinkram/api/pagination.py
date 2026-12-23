from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from typing import Dict
from typing import Generator
from typing import Generic
from typing import List
from typing import Mapping
from typing import Optional
from typing import TypeVar
from typing import cast

from kleinkram.api.client import AuthenticatedClient
from kleinkram.errors import NoMatchingResources
from kleinkram.errors import extract_request_id

DataPage = Dict[str, Any]
T = TypeVar("T")


PAGE_SIZE = 128
SKIP = "skip"
TAKE = "take"
EXACT_MATCH = "exactMatch"


@dataclass(frozen=True)
class Listing(Generic[T]):
    """the first entries of a list and how many entries the whole list has"""

    entries: List[T]
    total: int


def _pages(
    client: AuthenticatedClient,
    endpoint: str,
    params: Optional[Mapping[str, Any]],
    page_size: int,
    exact_match: bool,
) -> Generator[Dict[str, Any], None, None]:
    params = dict(params or {})

    params[TAKE] = page_size
    params[SKIP] = 0
    if exact_match:
        params[EXACT_MATCH] = str(exact_match).lower()  # pass string rather than bool

    while True:
        resp = client.get(endpoint, params=params)

        # explicitly handle 404 if json contains message
        if resp.status_code == 404 and "message" in resp.json():
            raise NoMatchingResources(resp.json()["message"], request_id=extract_request_id(resp))

        # raise for other errors
        resp.raise_for_status()

        paged_data = resp.json()
        yield paged_data

        count = cast(int, paged_data["count"])
        skip = cast(int, paged_data["skip"])
        take = cast(int, paged_data["take"])

        if count - skip - take <= 0 or not paged_data["data"]:
            return

        params[SKIP] = skip + len(paged_data["data"])


def paginated_request(
    client: AuthenticatedClient,
    endpoint: str,
    params: Optional[Mapping[str, Any]] = None,
    max_entries: Optional[int] = None,
    page_size: int = PAGE_SIZE,
    exact_match: bool = False,
) -> Generator[DataPage, None, None]:
    total_entries_count = 0
    for paged_data in _pages(client, endpoint, params, page_size, exact_match):
        for entry in cast(List[DataPage], paged_data["data"]):
            total_entries_count += 1
            yield entry
            if max_entries is not None and max_entries <= total_entries_count:
                return


def limited_request(
    client: AuthenticatedClient,
    endpoint: str,
    params: Optional[Mapping[str, Any]] = None,
    limit: Optional[int] = None,
    exact_match: bool = False,
) -> Listing[DataPage]:
    """\
    fetches the first `limit` entries (all for `None`) and the size of the whole list
    """
    page_size = PAGE_SIZE if limit is None else max(1, min(limit, PAGE_SIZE))
    entries: List[DataPage] = []
    total = 0
    for paged_data in _pages(client, endpoint, params, page_size, exact_match):
        total = cast(int, paged_data["count"])
        entries.extend(cast(List[DataPage], paged_data["data"]))
        if limit is not None and len(entries) >= limit:
            return Listing(entries=entries[:limit], total=total)
    return Listing(entries=entries, total=total)
