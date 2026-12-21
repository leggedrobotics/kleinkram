from __future__ import annotations

import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from datetime import timezone
from enum import Enum
from pathlib import Path
from typing import Any
from typing import Dict
from typing import Generator
from typing import Iterator
from typing import List
from typing import Mapping
from typing import Optional
from typing import Sequence
from typing import Tuple
from typing import Type
from typing import TypeVar
from uuid import UUID

import httpx

import kleinkram.errors
from kleinkram._version import __version__
from kleinkram.api.client import CLI_VERSION_HEADER
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.deser import ExecutionObject
from kleinkram.api.deser import FileObject
from kleinkram.api.deser import MissionObject
from kleinkram.api.deser import ProjectObject
from kleinkram.api.deser import TemplateObject
from kleinkram.api.deser import TriggerObject
from kleinkram.api.deser import _parse_action_template
from kleinkram.api.deser import _parse_action_trigger
from kleinkram.api.deser import _parse_diagnostic
from kleinkram.api.deser import _parse_execution
from kleinkram.api.deser import _parse_file
from kleinkram.api.deser import _parse_mission
from kleinkram.api.deser import _parse_project
from kleinkram.api.deser import _parse_template_owner
from kleinkram.api.pagination import Listing
from kleinkram.api.pagination import limited_request
from kleinkram.api.pagination import paginated_request
from kleinkram.api.query import ExecutionQuery
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.api.query import TriggerQuery
from kleinkram.api.query import describe_file_query
from kleinkram.api.query import describe_mission_query
from kleinkram.api.query import describe_project_query
from kleinkram.api.query import describe_query
from kleinkram.api.query import file_not_found
from kleinkram.api.query import file_query_is_unique
from kleinkram.api.query import mission_not_found
from kleinkram.api.query import mission_query_is_unique
from kleinkram.api.query import project_not_found
from kleinkram.api.query import project_query_is_unique
from kleinkram.config import get_config
from kleinkram.errors import AccessDenied
from kleinkram.errors import InvalidFileQuery
from kleinkram.errors import InvalidMissionMetadata
from kleinkram.errors import InvalidMissionQuery
from kleinkram.errors import InvalidProjectQuery
from kleinkram.errors import MissionExists
from kleinkram.errors import MissionNotFound
from kleinkram.errors import MissionValidationError
from kleinkram.errors import NoMatchingResources
from kleinkram.errors import NotFound
from kleinkram.errors import NotSupportedByServer
from kleinkram.errors import ProjectExists
from kleinkram.errors import ProjectNotFound
from kleinkram.errors import ProjectValidationError
from kleinkram.errors import TemplateExists
from kleinkram.errors import TemplateNotFound
from kleinkram.errors import TemplateValidationError
from kleinkram.errors import extract_request_id
from kleinkram.models import ActionCompletedConfig
from kleinkram.models import ActionTemplate
from kleinkram.models import ActionTrigger
from kleinkram.models import Diagnostic
from kleinkram.models import Execution
from kleinkram.models import File
from kleinkram.models import MetadataPayloadValue
from kleinkram.models import Mission
from kleinkram.models import Project
from kleinkram.models import TemplateOwner
from kleinkram.models import TriggerConfig
from kleinkram.models import TriggerType
from kleinkram.utils import is_valid_uuid4
from kleinkram.utils import minutes_to_hours
from kleinkram.utils import parse_uuid_like
from kleinkram.utils import split_args

__all__ = [
    "_get_api_version",
    "_claim_admin",
    "_create_mission",
    "_create_project",
    "_update_mission",
    "_update_project",
    "_delete_files",
    "_delete_mission",
    "_delete_project",
    "get_project_readme",
    "_update_project_readme",
    "_delete_project_readme",
    "get_files",
    "get_missions",
    "get_projects",
    "get_project",
    "get_mission",
    "get_file",
    "get_file_by_id",
]


CLAIM_ADMIN = "/users/admin/claim"
GET_STATUS = "/users/me"

UPDATE_PROJECT = "/projects"
CREATE_MISSION = "/missions"
CREATE_PROJECT = "/projects"


FILE_ENDPOINT = "/files"
MISSION_ENDPOINT = "/missions"
PROJECT_ENDPOINT = "/projects"

# the single file route, the only one returning the topics of a file
FILE_BY_ID_ENDPOINT = "/files/{}"

# the metadata fields of one project; every project owns its fields
PROJECT_METADATA_TYPES = "/projects/{}/metadata-types"

ACTION_ENDPOINT = "/action"


class Params(str, Enum):
    FILE_PATTERNS = "filePatterns"
    FILE_IDS = "fileUuids"
    MISSION_PATTERNS = "missionPatterns"
    MISSION_IDS = "missionUuids"
    PROJECT_PATTERNS = "projectPatterns"
    PROJECT_IDS = "projectUuids"
    INCLUDE_STATES = "includeStates"
    EXCLUDE_STATES = "excludeStates"


def _project_query_to_params(
    project_query: ProjectQuery,
) -> Dict[str, List[str]]:
    params = {}
    if project_query.patterns:
        params[Params.PROJECT_PATTERNS.value] = project_query.patterns
    if project_query.ids:
        params[Params.PROJECT_IDS.value] = list(map(str, project_query.ids))
    return params


def _mission_query_to_params(mission_query: MissionQuery) -> Dict[str, List[str]]:
    params = _project_query_to_params(mission_query.project_query)
    if mission_query.patterns:
        params[Params.MISSION_PATTERNS.value] = mission_query.patterns
    if mission_query.ids:
        params[Params.MISSION_IDS.value] = list(map(str, mission_query.ids))
    return params


def _file_query_to_params(file_query: FileQuery) -> Dict[str, List[str]]:
    params = _mission_query_to_params(file_query.mission_query)
    if file_query.patterns:
        params[Params.FILE_PATTERNS.value] = list(file_query.patterns)
    if file_query.ids:
        params[Params.FILE_IDS.value] = list(map(str, file_query.ids))
    if file_query.include_states:
        params[Params.INCLUDE_STATES.value] = file_query.include_states
    if file_query.exclude_states:
        params[Params.EXCLUDE_STATES.value] = file_query.exclude_states
    return params


def _execution_query_to_params(query: ExecutionQuery) -> Dict[str, Any]:
    params: Dict[str, Any] = {}

    if query.project_uuid is not None:
        params["projectUuid"] = str(query.project_uuid)
    if query.mission_uuid is not None:
        params["missionUuid"] = str(query.mission_uuid)
    if query.template_name:
        params["templateName"] = query.template_name

    return params


@contextmanager
def _unmatched_names_as_not_found(mission_query: MissionQuery, exact_match: bool) -> Iterator[None]:
    """\
    the server answers a listing whose project or mission names or ids match
    nothing with a 404 naming the kind; raise the `NotFound` for that part of
    the query
    """
    try:
        yield
    except NoMatchingResources as e:
        not_found = _not_found_for(e.raw_message(), mission_query, exact_match)
        if not_found is None:
            raise
        not_found.request_id = e.request_id
        raise not_found from e


def _not_found_for(message: str, mission_query: MissionQuery, exact_match: bool) -> Optional[NotFound]:
    """the `NotFound` for the part of the query a "matched nothing" message names"""
    project_query = mission_query.project_query
    if message.startswith("The following Project patterns"):
        missing = _patterns_named_in(message, project_query.patterns)
        return project_not_found(ProjectQuery(patterns=missing), exact_match=exact_match)
    if message.startswith("The following Project UUIDs"):
        missing_ids = _ids_named_in(message, project_query.ids)
        return project_not_found(ProjectQuery(ids=missing_ids), exact_match=exact_match)
    if message.startswith("The following Mission patterns"):
        missing = _patterns_named_in(message, mission_query.patterns)
        return mission_not_found(MissionQuery(patterns=missing, project_query=project_query), exact_match=exact_match)
    if message.startswith("The following Mission UUIDs"):
        missing_ids = _ids_named_in(message, mission_query.ids)
        return mission_not_found(MissionQuery(ids=missing_ids, project_query=project_query), exact_match=exact_match)
    return None


def _patterns_named_in(message: str, patterns: List[str]) -> List[str]:
    """\
    the patterns the server lists as matching nothing, out of those sent; the
    server joins them with ", ", so a name containing one falls back to all
    """
    named = message.partition(": ")[2].split(", ")
    return [pattern for pattern in patterns if pattern in named] or patterns


def _ids_named_in(message: str, ids: List[UUID]) -> List[UUID]:
    """\
    the ids the server lists as missing, out of those sent; an id the query
    did not hold (an API key's own mission) falls back to all
    """
    named = message.partition(": ")[2].split(", ")
    return [id_ for id_ in ids if str(id_) in named] or ids


def get_files(
    client: AuthenticatedClient,
    file_query: FileQuery,
    max_entries: Optional[int] = None,
    exact_match: bool = False,
) -> Generator[File, None, None]:
    params = _file_query_to_params(file_query)
    response_stream = paginated_request(client, FILE_ENDPOINT, params=params, max_entries=max_entries, exact_match=exact_match)
    with _unmatched_names_as_not_found(file_query.mission_query, exact_match):
        yield from map(lambda f: _parse_file(FileObject(f)), response_stream)


def get_missions(
    client: AuthenticatedClient,
    mission_query: MissionQuery,
    max_entries: Optional[int] = None,
    exact_match: bool = False,
) -> Generator[Mission, None, None]:
    params = _mission_query_to_params(mission_query)
    response_stream = paginated_request(
        client, MISSION_ENDPOINT, params=params, max_entries=max_entries, exact_match=exact_match
    )
    with _unmatched_names_as_not_found(mission_query, exact_match):
        yield from map(lambda m: _parse_mission(MissionObject(m)), response_stream)


def get_projects(
    client: AuthenticatedClient,
    project_query: ProjectQuery,
    max_entries: Optional[int] = None,
    exact_match: bool = False,
) -> Generator[Project, None, None]:
    params = _project_query_to_params(project_query)
    response_stream = paginated_request(
        client,
        PROJECT_ENDPOINT,
        params=params,
        max_entries=max_entries,
        exact_match=exact_match,
    )
    yield from map(lambda p: _parse_project(ProjectObject(p)), response_stream)


# lists cut to a limit keep the newest entries
NEWEST_FIRST = {"sortBy": "createdAt", "sortOrder": "desc"}


@dataclass(frozen=True)
class ListingOptions:
    """\
    the order and recording time range of a listing

    `sort_by` is a sort key of the API (e.g. `recordingStartDate`); without
    it the newest entries come first. The range matches entities whose
    recording overlaps it, never one without a recording time.
    """

    sort_by: Optional[str] = None
    descending: bool = False
    recorded_after: Optional[datetime] = None
    recorded_before: Optional[datetime] = None


def _utc_iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _listing_options_to_params(options: ListingOptions) -> Dict[str, str]:
    params: Dict[str, str] = dict(NEWEST_FIRST)
    if options.sort_by is not None:
        params = {"sortBy": options.sort_by, "sortOrder": "desc" if options.descending else "asc"}
    if options.recorded_after is not None:
        params["startDate"] = _utc_iso(options.recorded_after)
    if options.recorded_before is not None:
        params["endDate"] = _utc_iso(options.recorded_before)
    if options.recorded_after is not None or options.recorded_before is not None:
        # explicit, so that a server without recording ranges rejects the
        # request instead of filtering by another time
        params["dateField"] = "recorded"
    return params


def get_file_listing(
    client: AuthenticatedClient,
    file_query: FileQuery,
    *,
    limit: Optional[int],
    options: ListingOptions = ListingOptions(),
) -> Listing[File]:
    params = {**_file_query_to_params(file_query), **_listing_options_to_params(options)}
    with _unmatched_names_as_not_found(file_query.mission_query, exact_match=False):
        listing = limited_request(client, FILE_ENDPOINT, params=params, limit=limit)
    return Listing(entries=[_parse_file(FileObject(f)) for f in listing.entries], total=listing.total)


def get_mission_listing(
    client: AuthenticatedClient,
    mission_query: MissionQuery,
    *,
    limit: Optional[int],
    options: ListingOptions = ListingOptions(),
) -> Listing[Mission]:
    params = {**_mission_query_to_params(mission_query), **_listing_options_to_params(options)}
    listing = limited_request(client, MISSION_ENDPOINT, params=params, limit=limit)
    if not listing.entries:
        _raise_if_names_match_nothing(client, mission_query)
    return Listing(entries=[_parse_mission(MissionObject(m)) for m in listing.entries], total=listing.total)


def _raise_if_names_match_nothing(client: AuthenticatedClient, mission_query: MissionQuery) -> None:
    """\
    the server answers a mission listing whose names or ids match nothing with
    an empty list, which an empty project or a recording time range also give;
    asked without the range, the names and ids tell them apart

    the file listing checks every project named, also one the user sees only
    through a shared mission; the project listing would not do, as it takes
    no API keys, which actions log in with
    """
    project_query = mission_query.project_query
    if project_query.patterns or project_query.ids:
        project_only = MissionQuery(project_query=project_query)
        with _unmatched_names_as_not_found(project_only, exact_match=False):
            limited_request(client, FILE_ENDPOINT, params=_mission_query_to_params(project_only), limit=1)
    if mission_query.patterns or mission_query.ids:
        if next(get_missions(client, mission_query, max_entries=1), None) is None:
            raise mission_not_found(mission_query)


def get_project_listing(client: AuthenticatedClient, project_query: ProjectQuery, *, limit: Optional[int]) -> Listing[Project]:
    params = {**_project_query_to_params(project_query), **NEWEST_FIRST}
    listing = limited_request(client, PROJECT_ENDPOINT, params=params, limit=limit)
    return Listing(entries=[_parse_project(ProjectObject(p)) for p in listing.entries], total=listing.total)


LIST_ACTIONS_ENDPOINT = "/actions"


def get_executions(
    client: AuthenticatedClient,
    query: Optional[ExecutionQuery] = None,
) -> Generator[Execution, None, None]:
    params = _execution_query_to_params(query) if query else None
    response_stream = paginated_request(client, LIST_ACTIONS_ENDPOINT, params=params)
    yield from map(lambda p: _parse_execution(ExecutionObject(p)), response_stream)


def get_execution_listing(
    client: AuthenticatedClient, query: Optional[ExecutionQuery] = None, *, limit: Optional[int]
) -> Listing[Execution]:
    # the server lists executions newest first
    params = _execution_query_to_params(query) if query else None
    listing = limited_request(client, LIST_ACTIONS_ENDPOINT, params=params, limit=limit)
    return Listing(entries=[_parse_execution(ExecutionObject(e)) for e in listing.entries], total=listing.total)


def get_execution(
    client: AuthenticatedClient,
    execution_id: UUID,
) -> Execution:
    resp = client.get(f"{ACTION_ENDPOINT}s/{execution_id}")
    if resp.status_code == 404:
        raise kleinkram.errors.ExecutionNotFound(name=f"with id {execution_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()
    execution_object = resp.json()

    try:
        logs_resp = client.get(f"{ACTION_ENDPOINT}s/{execution_id}/logs")
        if logs_resp.status_code == 200:
            execution_object["logs"] = logs_resp.json().get("data", [])
    except Exception:
        pass

    return _parse_execution(ExecutionObject(execution_object))


def get_template_revisions(
    client: AuthenticatedClient,
    template_id: UUID,
) -> Generator[ActionTemplate, None, None]:
    try:
        response_stream = paginated_request(client, f"/templates/{template_id}/revisions")
        yield from map(lambda p: _parse_action_template(TemplateObject(p)), response_stream)
    except ValueError as e:
        raise kleinkram.errors.TemplateNotFound(name=f"with id {template_id}") from e
    except httpx.HTTPStatusError:
        raise


def get_template(
    client: AuthenticatedClient,
    template_id: UUID,
) -> ActionTemplate:
    # the backend does not expose a single GET /templates/:uuid endpoint
    # fetching its revisions and filtering is the most efficient available method
    for template in get_template_revisions(client, template_id):
        if template.uuid == template_id:
            return template

    raise kleinkram.errors.TemplateNotFound(name=f"with id {template_id}")


def get_templates(
    client: AuthenticatedClient,
) -> Generator[ActionTemplate, None, None]:
    response_stream = paginated_request(client, "/templates")
    yield from map(lambda p: _parse_action_template(TemplateObject(p)), response_stream)


LIST_ACTIONTRIGGERS_ENDPOINT = "/triggers"
# MAX_TAKE of the API
TRIGGER_MAX_TAKE = 10_000

# every single-trigger operation (get / update / delete) addresses the same route
TRIGGER_ENDPOINT = "/triggers/{}"


def get_triggers(client: AuthenticatedClient, query: Optional[TriggerQuery] = None) -> List[ActionTrigger]:
    return get_trigger_listing(client, query, limit=None).entries


def get_trigger_listing(
    client: AuthenticatedClient, query: Optional[TriggerQuery] = None, *, limit: Optional[int]
) -> Listing[ActionTrigger]:
    base: Dict[str, Any] = {"missionUuid": str(query.mission_uuid)} if query and query.mission_uuid else {}
    raw: List[Dict[str, Any]] = []
    while True:
        params = dict(base)
        if limit is not None:
            params["skip"] = len(raw)
            params["take"] = min(limit - len(raw), TRIGGER_MAX_TAKE)
        # each page is one array, with the number of all matching triggers in a header
        resp = client.get(LIST_ACTIONTRIGGERS_ENDPOINT, params=params)
        resp.raise_for_status()
        page = resp.json()
        total_header = resp.headers.get("X-Total-Count")
        if total_header is None:
            # servers without trigger paging ignore `skip` and `take`, return every
            # trigger in no fixed order and need sorting here
            page.sort(key=lambda t: t.get("createdAt") or "", reverse=True)
            entries = page if limit is None else page[:limit]
            return Listing(entries=[_parse_action_trigger(TriggerObject(p)) for p in entries], total=len(page))
        raw.extend(page)
        total = int(total_header)
        if limit is None or not page or len(raw) >= min(limit, total):
            return Listing(entries=[_parse_action_trigger(TriggerObject(p)) for p in raw], total=total)


def get_trigger(
    client: AuthenticatedClient,
    trigger_uuid: UUID,
) -> ActionTrigger:
    resp = client.get(TRIGGER_ENDPOINT.format(trigger_uuid))
    if resp.status_code == 404:
        raise kleinkram.errors.TriggerNotFound(name=f"with id {trigger_uuid}", request_id=extract_request_id(resp))
    resp.raise_for_status()
    return _parse_action_trigger(TriggerObject(resp.json()))


T = TypeVar("T")


def _only_match(matches: Iterator[T], *, not_found: Exception, ambiguous: Exception) -> T:
    first = next(matches, None)
    if first is None:
        raise not_found
    if next(matches, None) is not None:
        raise ambiguous
    return first


def _check_strict_names(query: Any, error: Type[Exception]) -> None:
    """\
    a strict lookup must name every entity exactly; blank names do not
    identify anything (wildcards are already rejected by the uniqueness checks)
    """
    while query is not None:
        if any(not pattern.strip() for pattern in query.patterns):
            raise error(f"Blank names do not identify anything: {describe_query(query)}")
        query = getattr(query, "mission_query", None) or getattr(query, "project_query", None)


def get_project(
    client: AuthenticatedClient, query: ProjectQuery, exact_match: bool = False, *, strict: bool = False
) -> Project:
    """\
    get a unique project by specifying a project spec

    `strict` (used before deleting) matches the name exactly and fails
    instead of returning the first of several matches
    """
    if not project_query_is_unique(query):
        raise InvalidProjectQuery(f"{describe_project_query(query)} does not name exactly one project")
    if not strict:
        try:
            return next(get_projects(client, query, exact_match=exact_match))
        except StopIteration:
            raise project_not_found(query, exact_match=exact_match)

    _check_strict_names(query, InvalidProjectQuery)
    return _only_match(
        get_projects(client, query, exact_match=True),
        not_found=project_not_found(query, exact_match=True),
        ambiguous=InvalidProjectQuery(f"{describe_project_query(query)} matches more than one project"),
    )


def get_mission(client: AuthenticatedClient, query: MissionQuery, *, strict: bool = False) -> Mission:
    """\
    get a unique mission by specifying a mission query

    `strict` (used before deleting) matches the project name exactly instead
    of as a substring and fails instead of returning the first of several matches
    """
    if not mission_query_is_unique(query):
        raise InvalidMissionQuery(f"{describe_mission_query(query)} does not name exactly one mission")
    if not strict:
        try:
            return next(get_missions(client, query))
        except StopIteration:
            raise mission_not_found(query)

    _check_strict_names(query, InvalidMissionQuery)
    return _only_match(
        get_missions(client, query, exact_match=True),
        not_found=mission_not_found(query, exact_match=True),
        ambiguous=InvalidMissionQuery(f"{describe_mission_query(query)} matches more than one mission"),
    )


def get_file_by_id(client: AuthenticatedClient, file_id: UUID) -> File:
    """\
    get a single file by its id, including its topics
    """
    resp = client.get(FILE_BY_ID_ENDPOINT.format(file_id))
    if resp.status_code == 404:
        raise kleinkram.errors.FileNotFound(name=f"with id {file_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()
    return _parse_file(FileObject(resp.json()))


def get_file(client: AuthenticatedClient, query: FileQuery, *, strict: bool = False) -> File:
    """\
    get a unique file by specifying a file query

    `strict` (used before deleting) matches the project name exactly instead
    of as a substring and fails instead of returning the first of several matches
    """
    if not file_query_is_unique(query):
        raise InvalidFileQuery(f"{describe_file_query(query)} does not name exactly one file")
    if strict:
        _check_strict_names(query, InvalidFileQuery)
        file = _only_match(
            get_files(client, query, exact_match=True),
            not_found=file_not_found(query, exact_match=True),
            ambiguous=InvalidFileQuery(f"{describe_file_query(query)} matches more than one file"),
        )
    else:
        try:
            file = next(get_files(client, query))
        except StopIteration:
            raise file_not_found(query)

    # listing files does not return topics; the query is resolved against the
    # list route (it is the only one accepting patterns and it reports missing
    # files as "not found" rather than "forbidden"), then completed here
    return get_file_by_id(client, file.id)


def _trigger_config_payload(config: TriggerConfig) -> dict[str, Any]:
    if isinstance(config, ActionCompletedConfig):
        return {
            "upstreamTemplateUuid": str(config.upstream_template_uuid),
            "states": [state.value for state in config.states],
        }
    return config.__dict__


def _create_trigger(
    client: AuthenticatedClient,
    name: str,
    description: str,
    template_uuid: UUID,
    mission_uuid: UUID,
    type_: TriggerType,
    config: TriggerConfig,
) -> UUID:
    payload = {
        "name": name,
        "description": description,
        "templateUuid": str(template_uuid),
        "missionUuid": str(mission_uuid),
        "type": type_.value,
        "config": _trigger_config_payload(config),
    }
    resp = client.post("/triggers", json=payload)
    resp.raise_for_status()

    return UUID(resp.json()["uuid"])


def _launch_execution(client: AuthenticatedClient, mission_uuid: UUID, template_uuid: UUID) -> UUID:
    """
    Submits a new action to the API and returns the action UUID.

    Raises:
        httpx.HTTPStatusError: If the API returns an error.
        KeyError: If the response is missing 'actionUUID'.
    """
    submit_payload = {
        "missionUUID": str(mission_uuid),
        "templateUUID": str(template_uuid),
    }

    resp = client.post(f"{ACTION_ENDPOINT}s", json=submit_payload)
    resp.raise_for_status()  # Raises on 4xx/5xx responses

    response_data = resp.json()
    execution_uuid_str = response_data.get("actionUUID")

    if not execution_uuid_str:
        raise KeyError("API response missing 'actionUUID'")

    return parse_uuid_like(execution_uuid_str)


SUBMIT_SCRIPT_ACTION_ENDPOINT = "/actions/script"


def _submit_script_action(
    client: AuthenticatedClient,
    mission_uuid: UUID,
    *,
    script: str,
    filename: str,
    max_runtime_hours: Optional[float] = None,
) -> UUID:
    """
    Submits a single Python file as an action and returns the action UUID.

    The script travels in the request body; the backend stores it and runs it on
    the shared `script-runner` template, so there is no template to pick here.

    Raises:
        httpx.HTTPStatusError: If the API returns an error.
        KeyError: If the response is missing 'actionUUID'.
    """
    payload: Dict[str, Any] = {
        "missionUUID": str(mission_uuid),
        "script": script,
        "filename": filename,
    }
    if max_runtime_hours is not None:
        payload["maxRuntimeHours"] = max_runtime_hours

    resp = client.post(SUBMIT_SCRIPT_ACTION_ENDPOINT, json=payload)
    resp.raise_for_status()

    action_uuid = resp.json().get("actionUUID")
    if not action_uuid:
        raise KeyError("API response missing 'actionUUID'")

    return parse_uuid_like(action_uuid)


def _create_template_version(
    client: AuthenticatedClient,
    template_id: UUID,
    name: str,
    description: str,
    docker_image: str,
    cpu_cores: int,
    cpu_memory_gb: int,
    gpu_memory_gb: int,
    max_runtime_minutes: int,
    access_rights: int,
    command: Optional[str] = None,
    entrypoint: Optional[str] = None,
) -> UUID:
    payload = {
        "uuid": str(template_id),
        "name": name,
        "description": description,
        "dockerImage": docker_image,
        "cpuCores": cpu_cores,
        "cpuMemory": cpu_memory_gb,
        "gpuMemory": gpu_memory_gb,
        # the backend expects the runtime limit in hours
        "maxRuntime": minutes_to_hours(max_runtime_minutes),
        "accessRights": access_rights,
    }

    if command is not None:
        payload["command"] = command
    if entrypoint is not None:
        payload["entrypoint"] = entrypoint

    resp = client.post(f"/templates/{template_id}/versions", json=payload)
    resp.raise_for_status()

    return UUID(resp.json()["uuid"])


def _create_template(
    client: AuthenticatedClient,
    name: str,
    description: str,
    docker_image: str,
    cpu_cores: int,
    cpu_memory_gb: int,
    gpu_memory_gb: int,
    max_runtime_minutes: int,
    access_rights: int = 0,
    command: Optional[str] = None,
    entrypoint: Optional[str] = None,
    owner: Optional[TemplateOwner] = None,
    visibility: Optional[str] = None,
) -> UUID:
    payload = {
        "name": name,
        "description": description,
        "dockerImage": docker_image,
        "cpuCores": cpu_cores,
        "cpuMemory": cpu_memory_gb,
        "gpuMemory": gpu_memory_gb,
        # the backend expects the runtime limit in hours
        "maxRuntime": minutes_to_hours(max_runtime_minutes),
        "accessRights": access_rights,
    }

    if command is not None:
        payload["command"] = command
    if entrypoint is not None:
        payload["entrypoint"] = entrypoint
    if owner is not None:
        payload.update(_owner_payload(owner))
    if visibility is not None:
        payload["visibility"] = visibility

    resp = client.post("/templates", json=payload)
    resp.raise_for_status()

    return UUID(resp.json()["uuid"])


def _owner_payload(owner: TemplateOwner) -> Dict[str, str]:
    key = "ownerProjectUuid" if owner.kind == "PROJECT" else "ownerGroupUuid"
    return {key: str(owner.uuid)}


def get_template_owner_options(client: AuthenticatedClient) -> List[TemplateOwner]:
    """The owners the logged-in user may give a template, their personal group first."""
    resp = client.get("/templates/owner-options")
    resp.raise_for_status()
    return [_parse_template_owner(owner) for owner in resp.json()["owners"]]


def _change_template_owner(client: AuthenticatedClient, template_id: UUID, owner: TemplateOwner) -> None:
    resp = client.put(f"/templates/{template_id}/owner", json=_owner_payload(owner))
    resp.raise_for_status()


def _change_template_visibility(client: AuthenticatedClient, template_id: UUID, visibility: str) -> None:
    resp = client.put(f"/templates/{template_id}/visibility", json={"visibility": visibility})
    resp.raise_for_status()


def _create_mission(
    client: AuthenticatedClient,
    project_id: UUID,
    mission_name: str,
    *,
    metadata: Dict[UUID, MetadataPayloadValue],
    ignore_missing_metadata: bool = False,
) -> UUID:
    # `tags` and `ignoreTags` are the pre-rename names of `metadata` and
    # `ignoreMissingMetadata`. Servers before the rename require `tags` and
    # reject unknown fields, newer servers still accept both as deprecated
    # aliases, so the old names are the only ones every server understands.
    payload = {
        "name": mission_name,
        "projectUUID": str(project_id),
        "tags": {str(k): v for k, v in metadata.items()},
        "ignoreTags": ignore_missing_metadata,
    }
    resp = client.post(CREATE_MISSION, json=payload)
    resp.raise_for_status()

    return UUID(resp.json()["uuid"])


def _create_project(client: AuthenticatedClient, project_name: str, description: str) -> UUID:
    payload = {"name": project_name, "description": description}
    resp = client.post(CREATE_PROJECT, json=payload)
    resp.raise_for_status()

    return UUID(resp.json()["uuid"])

    # TODO: add check for LOCATION metadata datatype


def _update_mission(client: AuthenticatedClient, mission_id: UUID, *, metadata: Dict[UUID, MetadataPayloadValue]) -> None:
    """\
    replaces the mission's *full* metadata set

    metadata types missing from `metadata` are removed by the API, so callers have
    to pass everything the mission should end up with (see
    `kleinkram.core.update_mission`, which merges partial updates)
    """
    payload = {
        "metadata": {str(k): v for k, v in metadata.items()},
    }
    resp = client.post(f"/missions/{mission_id}/metadata", json=payload)

    if resp.status_code == 404:
        raise MissionNotFound(name=f"with id {mission_id}", request_id=extract_request_id(resp))
    if resp.status_code == 403:
        raise AccessDenied(f"cannot update mission: {mission_id}", request_id=extract_request_id(resp))

    resp.raise_for_status()


def _update_file(
    client: AuthenticatedClient,
    file_id: UUID,
    *,
    filename: str,
    date: datetime,
) -> None:
    """\
    replaces the file's name and date

    the API requires both `filename` and `date` on every call, so callers have
    to pass the current values for the fields they do not want to change (see
    `kleinkram.core.update_file`, which merges partial updates)
    """
    if date.tzinfo is None:
        # a naive datetime would be read in the server's local time zone
        date = date.replace(tzinfo=timezone.utc)

    body: Dict[str, Any] = {
        "uuid": str(file_id),
        "filename": filename,
        "date": date.isoformat(),
    }

    resp = client.put(FILE_BY_ID_ENDPOINT.format(file_id), json=body)

    if resp.status_code == 404:
        raise kleinkram.errors.FileNotFound(name=f"with id {file_id}", request_id=extract_request_id(resp))
    if resp.status_code == 403:
        raise AccessDenied(f"cannot update file: {file_id}", request_id=extract_request_id(resp))

    resp.raise_for_status()


def _update_project(
    client: AuthenticatedClient,
    project_id: UUID,
    *,
    description: Optional[str] = None,
    new_name: Optional[str] = None,
) -> None:
    if description is None and new_name is None:
        raise ValueError("either description or new_name must be provided")

    body = {}
    if description is not None:
        body["description"] = description
    if new_name is not None:
        body["name"] = new_name
    resp = client.put(f"{UPDATE_PROJECT}/{project_id}", json=body)
    resp.raise_for_status()


def _update_trigger(
    client: AuthenticatedClient,
    trigger_uuid: UUID,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    template_uuid: Optional[UUID] = None,
    mission_uuid: Optional[UUID] = None,
    type_: Optional[TriggerType] = None,
    config: Optional[TriggerConfig] = None,
) -> None:

    if all(v is None for v in [name, description, template_uuid, mission_uuid, type_, config]):
        raise ValueError("at least one field must be updated")

    body: Dict[str, Any] = {}
    if name is not None:
        body["name"] = name
    if description is not None:
        body["description"] = description
    if template_uuid is not None:
        body["templateUuid"] = str(template_uuid)
    if mission_uuid is not None:
        body["missionUuid"] = str(mission_uuid)
    if type_ is not None:
        body["type"] = type_.value
    if config is not None:
        body["config"] = _trigger_config_payload(config)

    resp = client.patch(TRIGGER_ENDPOINT.format(trigger_uuid), json=body)
    resp.raise_for_status()


def _get_api_version() -> Tuple[int, int, int]:
    config = get_config()
    client = httpx.Client()

    resp = client.get(f"{config.endpoint.api}{GET_STATUS}", headers={CLI_VERSION_HEADER: __version__})
    vers_str = resp.headers.get("kleinkram-version")

    if not vers_str:
        return (0, 0, 0)

    vers = vers_str.split(".")

    try:
        return tuple(map(int, vers))  # type: ignore
    except ValueError:
        return (0, 0, 0)


def _claim_admin(client: AuthenticatedClient) -> None:
    """\
    the first user on the system could call this
    """
    response = client.post(CLAIM_ADMIN)
    response.raise_for_status()
    return


FILE_DELETE_MANY = "/files"


def _delete_files(client: AuthenticatedClient, file_ids: Sequence[UUID], mission_id: UUID) -> None:
    payload = {
        "uuids": [str(file_id) for file_id in file_ids],
        "missionUUID": str(mission_id),
    }
    resp = client.delete(FILE_DELETE_MANY, json=payload)
    resp.raise_for_status()


FILE_MOVE = "/files"
FILE_COPY = "/files/copy"


def _transfer_payload(file_ids: Sequence[UUID], mission_id: UUID, renames: Mapping[UUID, str]) -> Dict[str, Any]:
    return {
        "fileUUIDs": [str(file_id) for file_id in file_ids],
        "missionUUID": str(mission_id),
        "renames": {str(file_id): name for file_id, name in renames.items()},
    }


def _move_files(client: AuthenticatedClient, file_ids: Sequence[UUID], mission_id: UUID, renames: Mapping[UUID, str]) -> None:
    resp = client.patch(FILE_MOVE, json=_transfer_payload(file_ids, mission_id, renames))
    resp.raise_for_status()


def _copy_files(
    client: AuthenticatedClient, file_ids: Sequence[UUID], mission_id: UUID, renames: Mapping[UUID, str]
) -> List[UUID]:
    resp = client.post(FILE_COPY, json=_transfer_payload(file_ids, mission_id, renames))
    resp.raise_for_status()
    return [UUID(file_id) for file_id in resp.json()["fileUUIDs"]]


MISSION_DELETE_ONE = "/missions/{}"


def _delete_mission(client: AuthenticatedClient, mission_id: UUID) -> None:
    resp = client.delete(MISSION_DELETE_ONE.format(mission_id))

    # 409 is returned if the mission has files
    # 403 is returned if the mission does not exist / user cant delete

    resp.raise_for_status()


PROJECT_DELETE_ONE = "/projects/{}"


def _delete_project(client: AuthenticatedClient, project_id: UUID) -> None:
    resp = client.delete(PROJECT_DELETE_ONE.format(project_id))
    resp.raise_for_status()


PROJECT_README = "/projects/{}/readme"


def _check_readme_response(resp: httpx.Response, project_id: UUID) -> None:
    if resp.status_code == 404:
        # an unknown route is also a 404, with a message of its own
        if resp.text and "Cannot " in resp.text:
            raise NotSupportedByServer(
                "the server does not support project READMEs, it has to be updated first", request_id=extract_request_id(resp)
            )
        raise ProjectNotFound(name=f"with id {project_id}", request_id=extract_request_id(resp))
    if resp.status_code == 403:
        raise AccessDenied(f"cannot access the README of project: {project_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()


def get_project_readme(client: AuthenticatedClient, project_id: UUID) -> Optional[str]:
    """\
    the README of a project in Markdown, `None` if it has none
    """
    resp = client.get(PROJECT_README.format(project_id))
    _check_readme_response(resp, project_id)
    content: Optional[str] = resp.json()["content"]
    return content


def _update_project_readme(client: AuthenticatedClient, project_id: UUID, *, content: str) -> None:
    resp = client.put(PROJECT_README.format(project_id), json={"content": content})
    _check_readme_response(resp, project_id)


def _delete_project_readme(client: AuthenticatedClient, project_id: UUID) -> None:
    resp = client.delete(PROJECT_README.format(project_id))
    _check_readme_response(resp, project_id)


MISSION_README_FILE = "/missions/{}/readme-file"


def _set_mission_readme_file(client: AuthenticatedClient, mission_id: UUID, file_id: Optional[UUID]) -> None:
    resp = client.put(
        MISSION_README_FILE.format(mission_id),
        json={"fileUuid": str(file_id) if file_id else None},
    )
    if resp.status_code == 404:
        # an unknown route is also a 404, with a message of its own
        if resp.text and "Cannot " in resp.text:
            raise NotSupportedByServer(
                "the server does not support README files, it has to be updated first", request_id=extract_request_id(resp)
            )
        raise kleinkram.errors.FileNotFound(
            name=f"with id {file_id} in mission {mission_id}", request_id=extract_request_id(resp)
        )
    if resp.status_code == 403:
        raise AccessDenied(f"cannot change the README of mission: {mission_id}", request_id=extract_request_id(resp))
    if resp.status_code == 400:
        try:
            message = resp.json().get("message")
        except ValueError:
            message = None
        raise MissionValidationError(
            message or "only a Markdown file or a PDF can be the README",
            request_id=extract_request_id(resp),
        )
    resp.raise_for_status()


TEMPLATE_DELETE_ONE = "/templates/{}"


def _delete_template(client: AuthenticatedClient, template_id: UUID) -> None:
    resp = client.delete(TEMPLATE_DELETE_ONE.format(template_id))
    if resp.status_code == 404:
        raise TemplateNotFound(name=f"with id {template_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()


EXECUTION_DELETE_ONE = "/actions/{}"


def _delete_execution(client: AuthenticatedClient, execution_id: UUID) -> None:
    resp = client.delete(EXECUTION_DELETE_ONE.format(execution_id))
    if resp.status_code == 404:
        raise kleinkram.errors.ExecutionNotFound(name=f"with id {execution_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()


REPORT_DIAGNOSTIC_ENDPOINT = "/actions/{}/diagnostics"


def _get_diagnostics(client: AuthenticatedClient, execution_id: UUID) -> Tuple[List[Diagnostic], bool]:
    """
    Returns the diagnostics an execution reported and whether the list was
    truncated because the action reported more than Kleinkram keeps.
    """
    resp = client.get(REPORT_DIAGNOSTIC_ENDPOINT.format(execution_id))
    if resp.status_code == 404:
        raise kleinkram.errors.ExecutionNotFound(name=f"with id {execution_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()

    payload = resp.json()
    diagnostics = [_parse_diagnostic(entry) for entry in payload.get("data", [])]
    return diagnostics, bool(payload.get("truncated", False))


def _report_diagnostic(
    client: AuthenticatedClient,
    execution_id: UUID,
    *,
    severity: str,
    message: str,
    code: Optional[str] = None,
    file: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
) -> None:
    """
    Reports a single diagnostic on a running action.

    Only the disposable API key Kleinkram injects into the action container is
    accepted by this endpoint, so this only works from inside a running action.
    """
    payload: Dict[str, Any] = {"severity": severity, "message": message}
    if code is not None:
        payload["code"] = code
    if file is not None:
        payload["file"] = file
    if details is not None:
        payload["details"] = details

    resp = client.post(REPORT_DIAGNOSTIC_ENDPOINT.format(execution_id), json=payload)
    if resp.status_code == 404:
        raise kleinkram.errors.ExecutionNotFound(name=f"with id {execution_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()


def _cancel_execution(client: AuthenticatedClient, execution_id: UUID) -> None:
    resp = client.post(f"/actions/{execution_id}/cancel")
    if resp.status_code == 404:
        raise kleinkram.errors.ExecutionNotFound(name=f"with id {execution_id}", request_id=extract_request_id(resp))
    resp.raise_for_status()


def _delete_trigger(client: AuthenticatedClient, trigger_uuid: UUID) -> None:
    resp = client.delete(TRIGGER_ENDPOINT.format(trigger_uuid))
    if resp.status_code == 404:
        raise kleinkram.errors.TriggerNotFound(name=f"with id {trigger_uuid}", request_id=extract_request_id(resp))
    resp.raise_for_status()
