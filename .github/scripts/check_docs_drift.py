"""Fail when the docs drift from the code.

    python .github/scripts/check_docs_drift.py sidebar
        Every page in docs/ must be linked from the sidebar in
        docs/.vitepress/config.mts. Needs nothing but Python.

    python .github/scripts/check_docs_drift.py cli
        Every visible `klein` command and option must appear in
        docs/usage/python/cli.md. Needs the CLI installed (`pip install -e cli`).
        It only inspects the typer app; it never contacts a server.

Run both from the repository root. Add deliberate omissions to the allowlists
below, with a reason.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Iterator
from typing import List
from typing import Tuple

DOCS = Path("docs")
SIDEBAR_CONFIG = DOCS / ".vitepress" / "config.mts"
CLI_DOC = DOCS / "usage" / "python" / "cli.md"

# pages that are reachable without a sidebar entry
SIDEBAR_ALLOWLIST = {
    "index",  # the home page
}

# "klein <command> <option>" or "klein <command>" that cli.md may leave out
CLI_ALLOWLIST = {
    # shell completion that typer adds to every app
    "klein --install-completion",
    "klein --show-completion",
}


def check_sidebar() -> List[str]:
    config = SIDEBAR_CONFIG.read_text()
    links = set()
    for link in re.findall(r"link:\s*['\"]([^'\"]+)['\"]", config):
        if "://" in link:
            continue
        link = link.split("#", 1)[0].strip("/")
        link = re.sub(r"\.(md|html)$", "", link)
        links.add(link or "index")

    problems = []
    for page in sorted(DOCS.rglob("*.md")):
        relative = page.relative_to(DOCS)
        if relative.parts[0] in {"node_modules", ".vitepress", "public"}:
            continue
        name = relative.with_suffix("").as_posix()
        if name in SIDEBAR_ALLOWLIST or name in links:
            continue
        problems.append(
            f"{page} is not in the sidebar: add it to {SIDEBAR_CONFIG} "
            f"(or to SIDEBAR_ALLOWLIST in {Path(__file__).as_posix()})"
        )
    return problems


def _walk(command, path: Tuple[str, ...]) -> Iterator[Tuple[Tuple[str, ...], object]]:
    if getattr(command, "hidden", False):
        return
    yield path, command
    for name, sub in getattr(command, "commands", {}).items():
        yield from _walk(sub, path + (name,))


def _mentioned(text: str, needle: str) -> bool:
    return re.search(re.escape(needle) + r"(?![\w-])", text) is not None


def check_cli() -> List[str]:
    from typer.main import get_command

    from kleinkram.cli.app import app

    doc = CLI_DOC.read_text()
    problems = []
    for path, command in _walk(get_command(app), ("klein",)):
        name = " ".join(path)
        is_group = bool(getattr(command, "commands", None))
        if len(path) > 1 and not is_group and name not in CLI_ALLOWLIST and not _mentioned(doc, name):
            problems.append(f"`{name}` is not documented in {CLI_DOC}")

        for param in command.params:
            if param.param_type_name != "option" or getattr(param, "hidden", False):
                continue
            flags = [flag for flag in [*param.opts, *param.secondary_opts] if flag.startswith("--")]
            if not flags or f"{name} {flags[0]}" in CLI_ALLOWLIST:
                continue
            # a --flag/--no-flag pair is documented if either form is
            if not any(_mentioned(doc, flag) for flag in flags):
                problems.append(f"`{name} {'/'.join(flags)}` is not documented in {CLI_DOC}")
    return problems


def main(argv: List[str]) -> int:
    checks = {"sidebar": check_sidebar, "cli": check_cli}
    if len(argv) != 2 or argv[1] not in checks:
        print(f"usage: {argv[0]} {{{','.join(checks)}}}", file=sys.stderr)
        return 2

    problems = checks[argv[1]]()
    for problem in problems:
        print(f"::error::{problem}")
    if problems:
        print(
            f"{len(problems)} docs drift problem(s), see AGENTS.md (Keep the Documentation in Sync)",
            file=sys.stderr,
        )
        return 1
    print(f"docs {argv[1]} check passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
