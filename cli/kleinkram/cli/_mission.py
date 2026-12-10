from __future__ import annotations

from typing import List
from typing import Optional

import typer

import kleinkram.api.routes
import kleinkram.core
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.query import FileQuery
from kleinkram.api.query import MissionQuery
from kleinkram.api.query import ProjectQuery
from kleinkram.api.routes import get_file
from kleinkram.api.routes import get_mission
from kleinkram.api.routes import get_mission_listing
from kleinkram.api.routes import get_missions
from kleinkram.api.routes import get_project
from kleinkram.cli._deprecation import CompatCommand
from kleinkram.cli._deprecation import confirm_deletion
from kleinkram.cli._deprecation import prefer_new
from kleinkram.cli._deprecation import require
from kleinkram.cli._deprecation import warn_deprecated
from kleinkram.cli._list_limit import limit_option
from kleinkram.cli._list_limit import resolve_limit
from kleinkram.cli._list_order import SORT_HELP
from kleinkram.cli._list_order import MissionSort
from kleinkram.cli._list_order import listing_options
from kleinkram.cli._list_order import recorded_after_option
from kleinkram.cli._list_order import recorded_before_option
from kleinkram.cli._metadata import meta_option
from kleinkram.cli._metadata import resolve_metadata
from kleinkram.config import get_shared_state
from kleinkram.errors import InvalidMissionQuery
from kleinkram.printing import print_listing_footer
from kleinkram.printing import print_mission_info
from kleinkram.printing import print_missions
from kleinkram.utils import split_args

CREATE_HELP = "create a mission"
UPDATE_HELP = (
    "update a mission's metadata; the given fields are merged over the "
    "mission's existing metadata, fields that are not mentioned keep "
    "their current value"
)
DELETE_HELP = "delete a mission"
INFO_HELP = "get information about a mission"

README_HELP = "choose the file shown as the README of a mission"
README_SET_HELP = """\
Show a Markdown file or PDF of the mission as its README.

FILE is the name or id of a file in the mission.
"""
README_UNSET_HELP = "show the file called README.md as the README of a mission again"

mission_typer = typer.Typer(no_args_is_help=True, context_settings={"help_option_names": ["-h", "--help"]})
readme_typer = typer.Typer(no_args_is_help=True, context_settings={"help_option_names": ["-h", "--help"]})
mission_typer.add_typer(readme_typer, name="readme", help=README_HELP)


MISSION_ARG_HELP = "mission id or name"
PROJECT_OPT_HELP = "project id or name, required when the mission is given by name and not unique"
DEPRECATED_MISSION_FLAG = "--mission/-m"


def _mission_query(mission: str, project: Optional[str]) -> MissionQuery:
    mission_ids, mission_patterns = split_args([mission])
    project_ids, project_patterns = split_args([project] if project else [])

    return MissionQuery(
        ids=mission_ids,
        patterns=mission_patterns,
        project_query=ProjectQuery(ids=project_ids, patterns=project_patterns),
    )


@mission_typer.command(help=CREATE_HELP, cls=CompatCommand)
def create(
    name: Optional[str] = typer.Argument(None, metavar="NAME", help="mission name"),
    project: str = typer.Option(..., "--project", "-p", help="project id or name"),
    metadata: Optional[str] = typer.Option(None, help="path to metadata file (json or yaml)"),
    meta: Optional[List[str]] = meta_option(),
    ignore_missing_metadata: bool = typer.Option(False, help="ignore missing required metadata"),
    ignore_missing_tags: Optional[bool] = typer.Option(None, "--ignore-missing-tags/--no-ignore-missing-tags", hidden=True),
    mission_flag: Optional[str] = typer.Option(None, "--mission", "-m", hidden=True),
) -> None:
    name = require(prefer_new(name, mission_flag, old=DEPRECATED_MISSION_FLAG, new="the positional NAME argument"), "NAME")

    if ignore_missing_tags is not None:
        warn_deprecated(
            "--ignore-missing-tags/--no-ignore-missing-tags", "--ignore-missing-metadata/--no-ignore-missing-metadata"
        )
        ignore_missing_metadata = ignore_missing_tags

    project_ids, project_patterns = split_args([project])
    project_query = ProjectQuery(ids=project_ids, patterns=project_patterns)

    metadata_dct = resolve_metadata(metadata, meta) or {}

    client = AuthenticatedClient()
    project_parsed = get_project(client, project_query, exact_match=True)
    mission_id = kleinkram.core.create_mission(
        client,
        project_parsed.id,
        name,
        metadata=metadata_dct,
        ignore_missing_metadata=ignore_missing_metadata,
        required_metadata_types=project_parsed.required_metadata_types,
    )

    mission_parsed = get_mission(client, MissionQuery(ids=[mission_id]))
    print_mission_info(mission_parsed, pprint=get_shared_state().verbose)


@mission_typer.command(help=INFO_HELP, cls=CompatCommand)
def info(
    mission: Optional[str] = typer.Argument(None, metavar="MISSION", help=MISSION_ARG_HELP),
    project: Optional[str] = typer.Option(None, "--project", "-p", help=PROJECT_OPT_HELP),
    mission_flag: Optional[str] = typer.Option(None, "--mission", "-m", hidden=True),
) -> None:
    mission = require(
        prefer_new(mission, mission_flag, old=DEPRECATED_MISSION_FLAG, new="the positional MISSION argument"), "MISSION"
    )

    client = AuthenticatedClient()
    mission_parsed = get_mission(client, _mission_query(mission, project))
    print_mission_info(mission_parsed, pprint=get_shared_state().verbose)


@mission_typer.command(help=UPDATE_HELP, cls=CompatCommand)
def update(
    mission: Optional[str] = typer.Argument(None, metavar="MISSION", help=MISSION_ARG_HELP),
    project: Optional[str] = typer.Option(None, "--project", "-p", help=PROJECT_OPT_HELP),
    metadata: Optional[str] = typer.Option(
        None, help="path to metadata file (json or yaml); merged over the existing metadata"
    ),
    meta: Optional[List[str]] = meta_option(),
    mission_flag: Optional[str] = typer.Option(None, "--mission", "-m", hidden=True),
) -> None:
    mission = require(
        prefer_new(mission, mission_flag, old=DEPRECATED_MISSION_FLAG, new="the positional MISSION argument"), "MISSION"
    )
    mission_query = _mission_query(mission, project)

    metadata_dct = resolve_metadata(metadata, meta)
    if metadata_dct is None:
        raise typer.BadParameter("give the metadata with --metadata or --meta")

    client = AuthenticatedClient()
    mission_id = get_mission(client, mission_query).id
    kleinkram.core.update_mission(client=client, mission_id=mission_id, metadata=metadata_dct)

    mission_parsed = get_mission(client, MissionQuery(ids=[mission_id]))
    print_mission_info(mission_parsed, pprint=get_shared_state().verbose)


@mission_typer.command(help=DELETE_HELP, cls=CompatCommand)
def delete(
    mission: Optional[str] = typer.Argument(None, metavar="MISSION", help=MISSION_ARG_HELP),
    project: Optional[str] = typer.Option(None, "--project", "-p", help="project id or name, required when deleting by name"),
    yes: bool = typer.Option(False, "--yes", "-y", help="delete without asking for confirmation"),
    mission_flag: Optional[str] = typer.Option(None, "--mission", "-m", hidden=True),
    confirm_flag: bool = typer.Option(False, "--confirm", hidden=True),
) -> None:
    mission = require(
        prefer_new(mission, mission_flag, old=DEPRECATED_MISSION_FLAG, new="the positional MISSION argument"), "MISSION"
    )
    if confirm_flag:
        warn_deprecated("--confirm", "--yes/-y")
        yes = True

    mission_query = _mission_query(mission, project)
    if mission_query.patterns and not (mission_query.project_query.ids or mission_query.project_query.patterns):
        raise InvalidMissionQuery(
            "Mission query does not uniquely determine mission. "
            "Project name or id must be specified when deleting by mission name"
        )

    client = AuthenticatedClient()
    mission_parsed = get_mission(client, mission_query, strict=True)
    confirm_deletion(
        f"delete mission {mission_parsed.name} ({mission_parsed.id}) in project {mission_parsed.project_name}",
        yes=yes,
    )
    kleinkram.core.delete_mission(client=client, mission_id=mission_parsed.id)


@mission_typer.command(name="list", help="list missions")
def list_missions(
    projects: Optional[List[str]] = typer.Option(
        None, "--project", "-p", help="project name or id. Repeat flag for multiple values"
    ),
    missions: Optional[List[str]] = typer.Argument(None, help="mission names, ids or patterns"),
    limit: Optional[int] = limit_option(),
    sort: Optional[MissionSort] = typer.Option(None, "--sort", help=SORT_HELP),
    recorded_after: Optional[str] = recorded_after_option(),
    recorded_before: Optional[str] = recorded_before_option(),
) -> None:
    options = listing_options(sort, recorded_after, recorded_before)
    mission_ids, mission_patterns = split_args(missions or [])
    project_ids, project_patterns = split_args(projects or [])

    project_query = ProjectQuery(ids=project_ids, patterns=project_patterns)
    mission_query = MissionQuery(
        ids=mission_ids,
        patterns=mission_patterns,
        project_query=project_query,
    )

    client = AuthenticatedClient()
    listing = get_mission_listing(client, mission_query, limit=resolve_limit(limit), options=options)
    verbose = get_shared_state().verbose
    print_missions(listing.entries, pprint=verbose, server_order=sort is not None)
    if verbose:
        print_listing_footer(shown=len(listing.entries), total=listing.total, noun="missions", sort=sort)


@readme_typer.command(name="set", help=README_SET_HELP)
def readme_set(
    mission: str = typer.Argument(..., metavar="MISSION", help=MISSION_ARG_HELP),
    file: str = typer.Argument(..., metavar="FILE", help="file name or id in the mission"),
    project: Optional[str] = typer.Option(None, "--project", "-p", help=PROJECT_OPT_HELP),
) -> None:
    client = AuthenticatedClient()
    mission_parsed = get_mission(client, _mission_query(mission, project), strict=True)
    file_ids, file_patterns = split_args([file])
    file_parsed = get_file(
        client,
        FileQuery(ids=file_ids, patterns=file_patterns, mission_query=MissionQuery(ids=[mission_parsed.id])),
        strict=True,
    )
    kleinkram.api.routes._set_mission_readme_file(client, mission_parsed.id, file_parsed.id)
    typer.echo(f"{file_parsed.name} is shown as the README of {mission_parsed.name}", err=True)


@readme_typer.command(name="unset", help=README_UNSET_HELP)
def readme_unset(
    mission: str = typer.Argument(..., metavar="MISSION", help=MISSION_ARG_HELP),
    project: Optional[str] = typer.Option(None, "--project", "-p", help=PROJECT_OPT_HELP),
) -> None:
    client = AuthenticatedClient()
    mission_parsed = get_mission(client, _mission_query(mission, project), strict=True)
    kleinkram.api.routes._set_mission_readme_file(client, mission_parsed.id, None)
    typer.echo(f"README.md is shown as the README of {mission_parsed.name}", err=True)
