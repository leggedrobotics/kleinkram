"""\
the `--metadata FILE` and `--meta KEY=VALUE` options of the commands that set
mission metadata
"""

from __future__ import annotations

from pathlib import Path
from typing import Any
from typing import Dict
from typing import List
from typing import Optional

import typer

from kleinkram.utils import load_metadata
from kleinkram.utils import merge_metadata
from kleinkram.utils import parse_metadata_args

META_HELP = "set a metadata field, e.g. --meta experiment_date=2023-02-12; repeat for several, wins over --metadata"


def meta_option() -> Any:
    return typer.Option(None, "--meta", "-M", metavar="KEY=VALUE", help=META_HELP)


def resolve_metadata(metadata_file: Optional[str], meta: Optional[List[str]]) -> Optional[Dict[str, str]]:
    """\
    the metadata of `--metadata` with `--meta` merged over it, `None` if
    neither is given
    """
    try:
        overrides = parse_metadata_args(meta or [])
    except ValueError as e:
        raise typer.BadParameter(str(e), param_hint="--meta") from e

    if metadata_file is None and not overrides:
        return None
    base = load_metadata(Path(metadata_file)) if metadata_file is not None else {}
    return merge_metadata(base, overrides)
