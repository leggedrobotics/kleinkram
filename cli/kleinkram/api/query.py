"""\
this file contains dataclasses for specifying remote resources on kleinkram
here we also provide some helper functions to validate certain properties
of these specifications

additionally we provide wrappers around the api for fetching the specified
resources (TODO: move this part to another file)
"""

from __future__ import annotations

from dataclasses import dataclass
from dataclasses import field
from typing import List
from typing import Optional
from uuid import UUID

from kleinkram.errors import FileNotFound
from kleinkram.errors import InvalidMissionQuery
from kleinkram.errors import InvalidProjectQuery
from kleinkram.errors import MissionNotFound
from kleinkram.errors import ProjectNotFound

MAX_PARALLEL_REQUESTS = 32
SPECIAL_PATTERN_CHARS = ["*", "?", "[", "]"]


@dataclass
class ProjectQuery:
    patterns: List[str] = field(default_factory=list)
    ids: List[UUID] = field(default_factory=list)


@dataclass
class MissionQuery:
    patterns: List[str] = field(default_factory=list)
    ids: List[UUID] = field(default_factory=list)
    project_query: ProjectQuery = field(default_factory=ProjectQuery)


@dataclass
class FileQuery:
    patterns: List[str] = field(default_factory=list)
    ids: List[UUID] = field(default_factory=list)
    mission_query: MissionQuery = field(default_factory=MissionQuery)
    include_states: List[str] = field(default_factory=list)
    exclude_states: List[str] = field(default_factory=list)


@dataclass
class ExecutionQuery:
    """
    This matches the parameters supported by the backend. The backend
    does not yet support filtering by list of ids as for
    other resources (e.g. projects and missions).
    """

    project_uuid: Optional[UUID] = None
    mission_uuid: Optional[UUID] = None
    template_name: Optional[str] = None


@dataclass
class TriggerQuery:
    """
    This matches the parameters supported by the backend. The backend
    does not yet support filtering by list of ids as for
    other resources (e.g. projects and missions).
    """

    mission_uuid: Optional[UUID] = None


def _is_empty(query: ProjectQuery | MissionQuery | FileQuery) -> bool:
    return not query.patterns and not query.ids


def describe_names(patterns: List[str], ids: List[UUID]) -> str:
    """\
    the names and ids of a query as the user typed them: `'m1'`, `with id ...`
    """
    if ids and not patterns and len(ids) == 1:
        return f"with id {ids[0]}"
    return ", ".join([f"'{pattern}'" for pattern in patterns] + [str(id_) for id_ in ids])


def describe_project_query(query: ProjectQuery) -> str:
    return f"project {describe_names(query.patterns, query.ids)}"


def describe_mission_query(query: MissionQuery) -> str:
    text = f"mission {describe_names(query.patterns, query.ids)}"
    if not _is_empty(query.project_query):
        text += f" in {describe_project_query(query.project_query)}"
    return text


def describe_file_query(query: FileQuery) -> str:
    text = f"file {describe_names(query.patterns, query.ids)}"
    if not _is_empty(query.mission_query):
        text += f" in {describe_mission_query(query.mission_query)}"
    elif not _is_empty(query.mission_query.project_query):
        text += f" in {describe_project_query(query.mission_query.project_query)}"
    return text


def describe_query(query: ProjectQuery | MissionQuery | FileQuery) -> str:
    if isinstance(query, FileQuery):
        return describe_file_query(query)
    if isinstance(query, MissionQuery):
        return describe_mission_query(query)
    return describe_project_query(query)


def project_not_found(query: ProjectQuery, *, exact_match: bool = False) -> ProjectNotFound:
    return ProjectNotFound(name=describe_names(query.patterns, query.ids), query=query, exact_match=exact_match)


def mission_not_found(query: MissionQuery, *, exact_match: bool = False) -> MissionNotFound:
    parent = None
    if not _is_empty(query.project_query):
        parent = f"in {describe_project_query(query.project_query)}"
    return MissionNotFound(name=describe_names(query.patterns, query.ids), parent=parent, query=query, exact_match=exact_match)


def file_not_found(query: FileQuery, *, exact_match: bool = False) -> FileNotFound:
    parent = None
    if not _is_empty(query.mission_query):
        parent = f"in {describe_mission_query(query.mission_query)}"
    elif not _is_empty(query.mission_query.project_query):
        parent = f"in {describe_project_query(query.mission_query.project_query)}"
    return FileNotFound(name=describe_names(query.patterns, query.ids), parent=parent, query=query, exact_match=exact_match)


def check_mission_query_is_creatable(query: MissionQuery) -> str:
    """\
    check if a query is unique and can be used to create a mission
    returns: the mission name
    """
    if not mission_query_is_unique(query):
        raise InvalidMissionQuery(f"{describe_mission_query(query)} does not name exactly one mission")
    # cant create a missing by id
    if query.ids:
        raise InvalidMissionQuery(f"cannot create {describe_mission_query(query)}: a new mission needs a name, not an id")
    return query.patterns[0]


def check_project_query_is_creatable(query: ProjectQuery) -> str:
    if not project_query_is_unique(query):
        raise InvalidProjectQuery(f"{describe_project_query(query)} does not name exactly one project")
    # cant create a missing by id
    if query.ids:
        raise InvalidProjectQuery(f"cannot create {describe_project_query(query)}: a new project needs a name, not an id")
    return query.patterns[0]


def _pattern_is_unique(pattern: str) -> bool:
    for char in SPECIAL_PATTERN_CHARS:
        if char in pattern:
            return False
    return True


def project_query_is_unique(query: ProjectQuery) -> bool:
    # a single project id is specified
    if len(query.ids) == 1 and not query.patterns:
        return True

    # a single project name is specified
    if len(query.patterns) == 1 and _pattern_is_unique(query.patterns[0]):
        return True
    return False


def mission_query_is_unique(query: MissionQuery) -> bool:
    # a single mission id is specified
    if len(query.ids) == 1 and not query.patterns:
        return True

    # a single mission name a unique project spec are specified
    if project_query_is_unique(query.project_query) and len(query.patterns) == 1 and _pattern_is_unique(query.patterns[0]):
        return True
    return False


def file_query_is_unique(query: FileQuery) -> bool:
    # a single file id is specified
    if len(query.ids) == 1 and not query.patterns:
        return True

    # a single file name a unique mission spec are specified
    if mission_query_is_unique(query.mission_query) and len(query.patterns) == 1 and _pattern_is_unique(query.patterns[0]):
        return True
    return False
