"""\
personal API keys: created by a signed-in user for scripts and `klein` on
machines without a browser, limited to chosen projects and missions and to a
permission level
"""

from __future__ import annotations

from dataclasses import dataclass
from dataclasses import field
from datetime import datetime
from datetime import timedelta
from datetime import timezone
from enum import IntEnum
from typing import Any
from typing import List
from typing import Mapping
from typing import Optional
from typing import Sequence
from uuid import UUID

import dateutil.parser

from kleinkram.api.client import AuthenticatedClient

API_KEYS_ENDPOINT = "/api-keys"
CURRENT_API_KEY_ENDPOINT = "/api-keys/current"

# the server accepts at most this many days and at most this many entries
MAX_LIFETIME_DAYS = 365
MAX_SCOPE_ENTRIES = 100

LIST_TAKE = 100


class Permission(IntEnum):
    """the levels of access rights a key may grant, as the server numbers them"""

    READ = 0
    CREATE = 10
    WRITE = 20
    DELETE = 30

    @property
    def label(self) -> str:
        return self.name.capitalize()


@dataclass(frozen=True)
class ApiKeyMission:
    id: UUID
    name: str
    project_id: UUID
    project_name: str


@dataclass(frozen=True)
class ApiKey:
    id: UUID
    name: str
    # prefix and last four characters, e.g. `kkp_…a1b2`
    display_hint: str
    all_projects: bool
    permission: Permission
    # active, expired or revoked
    status: str
    created_at: datetime
    expires_at: datetime
    project_names: List[str] = field(default_factory=list)
    project_ids: List[UUID] = field(default_factory=list)
    missions: List[ApiKeyMission] = field(default_factory=list)
    revoked_at: Optional[datetime] = None
    last_used_at: Optional[datetime] = None
    last_used_ip: Optional[str] = None
    last_used_client: Optional[str] = None

    @property
    def access(self) -> str:
        """\
        what the key reaches, e.g. `All projects` or `forest, forest/run_04`
        """
        if self.all_projects:
            return "All projects"
        names = list(self.project_names) + [f"{m.project_name}/{m.name}" for m in self.missions]
        return ", ".join(names) if names else "nothing (deleted)"

    @property
    def summary(self) -> str:
        return f"{self.permission.label} · {self.access} · expires {self.expires_at.date().isoformat()}"


@dataclass(frozen=True)
class CreatedApiKey:
    # the key itself; the server keeps only a hash and cannot show it again
    key: str
    api_key: ApiKey


def _optional_datetime(data: Mapping[str, Any], key: str) -> Optional[datetime]:
    raw = data.get(key)
    return None if raw is None else dateutil.parser.isoparse(raw)


def parse_api_key(data: Mapping[str, Any]) -> ApiKey:
    return ApiKey(
        id=UUID(data["uuid"]),
        name=data["name"],
        display_hint=data["displayHint"],
        all_projects=bool(data["allProjects"]),
        permission=Permission(int(data["rights"])),
        status=data["status"],
        created_at=dateutil.parser.isoparse(data["createdAt"]),
        expires_at=dateutil.parser.isoparse(data["expiresAt"]),
        project_names=[p["name"] for p in data.get("projects", [])],
        project_ids=[UUID(p["uuid"]) for p in data.get("projects", [])],
        missions=[
            ApiKeyMission(
                id=UUID(m["uuid"]),
                name=m["name"],
                project_id=UUID(m["projectUuid"]),
                project_name=m["projectName"],
            )
            for m in data.get("missions", [])
        ],
        revoked_at=_optional_datetime(data, "revokedAt"),
        last_used_at=_optional_datetime(data, "lastUsedAt"),
        last_used_ip=data.get("lastUsedIp"),
        last_used_client=data.get("lastUsedClient"),
    )


def expiry_in_days(days: int, *, now: Optional[datetime] = None) -> datetime:
    if not 1 <= days <= MAX_LIFETIME_DAYS:
        raise ValueError(f"an API key expires within 1 to {MAX_LIFETIME_DAYS} days")
    return (now or datetime.now(timezone.utc)) + timedelta(days=days)


def list_api_keys(client: AuthenticatedClient) -> List[ApiKey]:
    """\
    active keys, then keys revoked or expired in the last 30 days
    """
    keys: List[ApiKey] = []
    while True:
        resp = client.get(API_KEYS_ENDPOINT, params={"skip": len(keys), "take": LIST_TAKE})
        resp.raise_for_status()
        page = resp.json()
        keys.extend(parse_api_key(entry) for entry in page["data"])
        if not page["data"] or len(keys) >= page["count"]:
            return keys


def create_api_key(
    client: AuthenticatedClient,
    *,
    name: str,
    expires_at: datetime,
    permission: Permission,
    all_projects: bool = False,
    project_ids: Sequence[UUID] = (),
    mission_ids: Sequence[UUID] = (),
) -> CreatedApiKey:
    if all_projects == bool(project_ids or mission_ids):
        raise ValueError("give either all_projects or at least one project or mission")
    if len(project_ids) + len(mission_ids) > MAX_SCOPE_ENTRIES:
        raise ValueError(f"an API key lists at most {MAX_SCOPE_ENTRIES} projects and missions")
    payload = {
        "name": name,
        "expiresAt": expires_at.astimezone(timezone.utc).isoformat(),
        "rights": int(permission),
        "allProjects": all_projects,
        "projectUuids": [str(i) for i in project_ids],
        "missionUuids": [str(i) for i in mission_ids],
    }
    resp = client.post(API_KEYS_ENDPOINT, json=payload)
    resp.raise_for_status()
    data = resp.json()
    return CreatedApiKey(key=data["key"], api_key=parse_api_key(data["apiKey"]))


def revoke_api_key(client: AuthenticatedClient, key_id: UUID) -> None:
    resp = client.delete(f"{API_KEYS_ENDPOINT}/{key_id}")
    resp.raise_for_status()


def describe_current_key(client: AuthenticatedClient) -> Optional[ApiKey]:
    """\
    the personal key the client logs in with, as the server sees it; `None` for
    an action key or a server without personal keys

    raises `httpx.HTTPStatusError` (401) if the server does not accept the key
    """
    resp = client.get(CURRENT_API_KEY_ENDPOINT)
    if resp.status_code in (403, 404):
        return None
    resp.raise_for_status()
    return parse_api_key(resp.json())
