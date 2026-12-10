from __future__ import annotations

from typing import List
from typing import Optional
from uuid import UUID

import typer
from rich.console import Console
from rich.table import Table
from rich.text import Text

import kleinkram.api.routes
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.api_keys import MAX_LIFETIME_DAYS
from kleinkram.api_keys import ApiKey
from kleinkram.api_keys import Permission
from kleinkram.api_keys import create_api_key
from kleinkram.api_keys import expiry_in_days
from kleinkram.api_keys import list_api_keys
from kleinkram.api_keys import revoke_api_key
from kleinkram.cli._deprecation import confirm_deletion
from kleinkram.config import get_config
from kleinkram.config import get_shared_state
from kleinkram.printing import format_timestamp
from kleinkram.printing import print_listing_table
from kleinkram.utils import is_valid_uuid4

HELP = """\
Manage your personal API keys.

An API key lets a script, or `klein` on a machine without a browser, act as
you: limited to the projects and missions you pick, to a permission level and
to an expiry date, and never with more than your own access. Use it with
`klein login <server> --key <key>` or the `KLEINKRAM_API_KEY` environment
variable.

Creating and revoking keys needs a regular login: a key cannot manage keys.
"""

key_typer = typer.Typer(
    no_args_is_help=True,
    context_settings={"help_option_names": ["-h", "--help"]},
    help=HELP,
)

PERMISSIONS = {permission.name.lower(): permission for permission in Permission}

KEYS_HIDE_ORDER = ("last used", "uuid", "created")


def _signed_in_client() -> AuthenticatedClient:
    """\
    the server refuses key management with a key, so say so before asking it
    """
    credentials = get_config().credentials
    if credentials is not None and credentials.api_key is not None:
        Console(stderr=True).print("[red]Managing API keys needs a regular login (`klein login`), not an API key.[/red]")
        raise typer.Exit(code=1)
    return AuthenticatedClient()


def _resolve_project(client: AuthenticatedClient, project: str) -> UUID:
    query = ProjectQuery(ids=[UUID(project)]) if is_valid_uuid4(project) else ProjectQuery(patterns=[project])
    return kleinkram.api.routes.get_project(client, query, strict=True).id


def _resolve_mission(client: AuthenticatedClient, mission: str) -> UUID:
    if is_valid_uuid4(mission):
        return kleinkram.api.routes.get_mission(client, MissionQuery(ids=[UUID(mission)])).id
    project, separator, name = mission.partition("/")
    if not separator or not project or not name:
        raise typer.BadParameter(f"'{mission}' is neither a mission UUID nor PROJECT/MISSION", param_hint="--mission")
    query = MissionQuery(patterns=[name], project_query=ProjectQuery(patterns=[project]))
    return kleinkram.api.routes.get_mission(client, query, strict=True).id


def _keys_table(keys: List[ApiKey]) -> Table:
    table = Table(title="API keys", expand=True)
    table.add_column("name")
    table.add_column("key", no_wrap=True)
    table.add_column("access")
    table.add_column("permission")
    table.add_column("expires", no_wrap=True)
    table.add_column("last used", no_wrap=True)
    table.add_column("uuid", style="green", no_wrap=True)
    for key in keys:
        style = "" if key.status == "active" else "dim"
        expires = key.expires_at.date().isoformat()
        if key.revoked_at is not None:
            expires = f"revoked ({key.revoked_at.date().isoformat()})"
        elif key.status != "active":
            expires = f"{key.status} ({expires})"
        table.add_row(
            Text(key.name, style=style),
            Text(key.display_hint, style=style),
            Text(key.access, style=style),
            Text(key.permission.label, style=style),
            Text(expires, style=style),
            Text(format_timestamp(key.last_used_at) if key.last_used_at else "never", style=style),
            Text(str(key.id), style="green"),
        )
    return table


@key_typer.command(name="list")
def list_keys_cli() -> None:
    """\
    Lists your API keys.

    Shows the active keys, then those revoked or expired in the last 30 days.
    With --no-verbose, prints the UUID of each active key.
    """
    keys = list_api_keys(_signed_in_client())
    if get_shared_state().verbose:
        print_listing_table(_keys_table(keys), hide_order=KEYS_HIDE_ORDER)
        return
    for key in keys:
        if key.status == "active":
            print(key.id)


@key_typer.command(name="create")
def create_key_cli(
    name: str = typer.Argument(..., help="A name that says where the key is used, e.g. 'upload script on lab PC'."),
    project: Optional[List[str]] = typer.Option(
        None, "--project", "-p", help="Project name or UUID the key reaches; repeat for several."
    ),
    mission: Optional[List[str]] = typer.Option(
        None, "--mission", "-m", help="Mission as PROJECT/MISSION or UUID the key reaches; repeat for several."
    ),
    all_projects: bool = typer.Option(False, "--all-projects", help="Reach every project you can access."),
    permission: str = typer.Option(
        "read",
        "--permission",
        help="The highest permission: read, create (also upload), write (also edit) or delete.",
    ),
    expires_in: int = typer.Option(30, "--expires-in", help=f"Days until the key expires (1 to {MAX_LIFETIME_DAYS})."),
) -> None:
    """\
    Creates an API key and prints it. The key is shown only once.
    """
    projects = project or []
    missions = mission or []
    if all_projects == bool(projects or missions):
        raise typer.BadParameter("Give --all-projects or at least one --project or --mission.")
    if permission.lower() not in PERMISSIONS:
        raise typer.BadParameter(f"Choose one of {', '.join(PERMISSIONS)}.", param_hint="--permission")
    try:
        expires_at = expiry_in_days(expires_in)
    except ValueError as e:
        raise typer.BadParameter(str(e), param_hint="--expires-in") from e

    client = _signed_in_client()
    created = create_api_key(
        client,
        name=name,
        expires_at=expires_at,
        permission=PERMISSIONS[permission.lower()],
        all_projects=all_projects,
        project_ids=[_resolve_project(client, p) for p in projects],
        mission_ids=[_resolve_mission(client, m) for m in missions],
    )

    stderr = Console(stderr=True)
    stderr.print(f"[green]✓[/green] Created API key [bold]{created.api_key.name}[/bold]: {created.api_key.summary}")
    stderr.print("[yellow]Copy the key now. It is shown only once.[/yellow]")
    # alone on stdout, for `KEY=$(klein key create …)`
    print(created.key)


@key_typer.command(name="revoke")
def revoke_key_cli(
    key: str = typer.Argument(..., help="UUID or name of the key."),
    yes: bool = typer.Option(False, "--yes", "-y", help="Do not ask for confirmation."),
) -> None:
    """\
    Revokes an API key. Scripts that use it stop working at once.
    """
    client = _signed_in_client()
    active = [k for k in list_api_keys(client) if k.status == "active"]
    matches = [k for k in active if str(k.id) == key.lower() or k.name == key]
    if not matches:
        raise typer.BadParameter(f"No active API key '{key}'.", param_hint="KEY")
    if len(matches) > 1:
        raise typer.BadParameter(f"Several active API keys are named '{key}'; give the UUID.", param_hint="KEY")
    target = matches[0]
    confirm_deletion(f"Revoke the API key '{target.name}' ({target.display_hint})", yes=yes)
    revoke_api_key(client, target.id)
    Console(stderr=True).print(f"[green]✓[/green] Revoked API key [bold]{target.name}[/bold]")
