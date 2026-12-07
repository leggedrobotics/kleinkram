"""\
the `-n/--limit` option of the `list` commands

Tables show the newest `DEFAULT_LIST_LIMIT` entries unless told otherwise.
The plain list of ids (`--no-verbose`) is what scripts read, so it lists
everything unless `-n` is given.
"""

from __future__ import annotations

from typing import Any
from typing import Optional

import typer

from kleinkram.config import get_shared_state

DEFAULT_LIST_LIMIT = 20


def limit_option() -> Any:
    return typer.Option(
        None,
        "--limit",
        "-n",
        min=0,
        show_default=False,
        help=f"list the newest N entries; 0 for all [default: {DEFAULT_LIST_LIMIT}, all with --no-verbose]",
    )


def resolve_limit(limit: Optional[int]) -> Optional[int]:
    """\
    the number of entries to fetch, `None` for all
    """
    if limit is None:
        return DEFAULT_LIST_LIMIT if get_shared_state().verbose else None
    return None if limit == 0 else limit
