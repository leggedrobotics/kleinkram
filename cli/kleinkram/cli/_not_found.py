"""\
how the CLI shows a `NotFound`: the part of the lookup that is missing, names
close to the one typed and the command listing what exists

the lookups only run once a lookup has already failed, so a command that finds
what it looks for makes no extra requests
"""

from __future__ import annotations

import shlex
from typing import Callable
from typing import Iterable
from typing import Iterator
from typing import List
from typing import Optional

from rich.markup import escape

from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.query import SPECIAL_PATTERN_CHARS
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.api.query import file_not_found
from kleinkram.api.query import mission_not_found
from kleinkram.api.query import project_not_found
from kleinkram.api.routes import get_files
from kleinkram.api.routes import get_missions
from kleinkram.api.routes import get_projects
from kleinkram.errors import NotFound
from kleinkram.utils import close_matches

# names compared for suggestions; a mission can hold many thousands of files
MAX_CANDIDATES = 1000

LIST_COMMANDS = {
    "project": "klein project list",
    "mission": "klein mission list",
    "file": "klein file list",
    "template": "klein template list",
    "execution": "klein execution list",
    "trigger": "klein trigger list",
    "saved server": "klein host",
}


def _single_name(patterns: List[str]) -> Optional[str]:
    if len(patterns) != 1 or any(char in patterns[0] for char in SPECIAL_PATTERN_CHARS):
        return None
    return patterns[0]


def _flag_args(flag: str, query: ProjectQuery | MissionQuery) -> List[str]:
    args = []
    for value in [*query.patterns, *map(str, query.ids)]:
        args += [flag, value]
    return args


def _command(base: str, args: List[str]) -> str:
    return " ".join([base, *map(shlex.quote, args)])


def _is_empty(query: ProjectQuery | MissionQuery | FileQuery) -> bool:
    return not query.patterns and not query.ids


def _exists(matches: Iterator[object]) -> bool:
    # listing below a project or mission that does not exist raises
    try:
        return next(matches, None) is not None
    except NotFound:
        return False


def _suggest(error: NotFound, patterns: List[str], names: Callable[[], Iterable[str]]) -> NotFound:
    name = _single_name(patterns)
    if name is not None:
        error.suggestions = close_matches(name, names())
    return error


def _project(client: AuthenticatedClient, query: ProjectQuery, exact_match: bool) -> NotFound:
    error = project_not_found(query, exact_match=exact_match)
    error.list_command = LIST_COMMANDS["project"]
    return _suggest(
        error,
        query.patterns,
        lambda: (p.name for p in get_projects(client, ProjectQuery(), max_entries=MAX_CANDIDATES)),
    )


def _missing_project(client: AuthenticatedClient, query: ProjectQuery, exact_match: bool) -> Optional[NotFound]:
    if _is_empty(query) or _exists(get_projects(client, query, max_entries=1, exact_match=exact_match)):
        return None
    return _project(client, query, exact_match)


def _mission(client: AuthenticatedClient, query: MissionQuery, exact_match: bool) -> NotFound:
    missing = _missing_project(client, query.project_query, exact_match)
    if missing is not None:
        return missing

    error = mission_not_found(query, exact_match=exact_match)
    error.list_command = _command(LIST_COMMANDS["mission"], _flag_args("-p", query.project_query))
    in_project = MissionQuery(project_query=query.project_query)
    return _suggest(
        error,
        query.patterns,
        lambda: (m.name for m in get_missions(client, in_project, max_entries=MAX_CANDIDATES, exact_match=exact_match)),
    )


def _file(client: AuthenticatedClient, query: FileQuery, exact_match: bool) -> NotFound:
    mission_query = query.mission_query
    if _is_empty(mission_query):
        missing = _missing_project(client, mission_query.project_query, exact_match)
    elif not _exists(get_missions(client, mission_query, max_entries=1, exact_match=exact_match)):
        missing = _mission(client, mission_query, exact_match)
    else:
        missing = None
    if missing is not None:
        return missing

    error = file_not_found(query, exact_match=exact_match)
    args = _flag_args("-p", mission_query.project_query) + _flag_args("-m", mission_query)
    error.list_command = _command(LIST_COMMANDS["file"], args)
    in_mission = FileQuery(mission_query=mission_query)
    return _suggest(
        error,
        query.patterns,
        lambda: (f.name for f in get_files(client, in_mission, max_entries=MAX_CANDIDATES, exact_match=exact_match)),
    )


def complete_not_found(exc: NotFound, client_factory: Callable[[], AuthenticatedClient]) -> NotFound:
    """\
    `exc`, or the error for the part of its lookup that is missing, with
    suggestions and a list command; `exc` itself if the server cannot tell
    """
    query = exc.query
    completed: NotFound = exc
    if isinstance(query, (ProjectQuery, MissionQuery, FileQuery)):
        lookup = {ProjectQuery: _project, MissionQuery: _mission, FileQuery: _file}[type(query)]
        try:
            completed = lookup(client_factory(), query, exc.exact_match)  # type: ignore[operator]
        except Exception:
            completed = exc
        # advice such as `--create` is about the missing part the command named
        if type(completed) is type(exc) and completed.advice is None:
            completed.advice = exc.advice

    if completed.list_command is None:
        completed.list_command = LIST_COMMANDS.get(completed.kind)
    return completed


def render_not_found(exc: NotFound) -> str:
    """\
    the panel body: what is missing, then how to go on
    """
    lines = [escape(exc.raw_message())]
    follow_up = []
    if exc.advice:
        follow_up.append(escape(exc.advice))
    if exc.suggestions:
        names = ", ".join(f"[yellow]{escape(name)}[/yellow]" for name in exc.suggestions)
        follow_up.append(f"Did you mean: {names}")
    if exc.list_command:
        follow_up.append(f"All {exc.kind}s: [cyan]{escape(exc.list_command)}[/cyan]")
    if follow_up:
        lines += ["", *follow_up]
    return "\n".join(lines)


def render_not_found_line(exc: NotFound) -> str:
    """\
    the same in one line, for `--no-verbose` and scripts reading stderr
    """
    text = f"Error: {exc.raw_message()}"
    if exc.advice:
        text += f" {exc.advice}"
    if exc.suggestions:
        text += f" Did you mean: {', '.join(exc.suggestions)}?"
    return text
