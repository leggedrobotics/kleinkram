from __future__ import annotations

import sys
from pathlib import Path
from typing import List
from typing import Optional

import typer
from rich.console import Console
from rich.markdown import Markdown

import kleinkram.api.routes
import kleinkram.core
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.query import ProjectQuery
from kleinkram.api.routes import get_project
from kleinkram.api.routes import get_project_listing
from kleinkram.api.routes import get_projects
from kleinkram.cli._deprecation import CompatCommand
from kleinkram.cli._deprecation import confirm_deletion
from kleinkram.cli._deprecation import prefer_new
from kleinkram.cli._deprecation import require
from kleinkram.cli._list_limit import limit_option
from kleinkram.cli._list_limit import resolve_limit
from kleinkram.config import get_shared_state
from kleinkram.printing import print_listing_footer
from kleinkram.printing import print_project_info
from kleinkram.printing import print_projects
from kleinkram.utils import split_args

project_typer = typer.Typer(no_args_is_help=True, context_settings={"help_option_names": ["-h", "--help"]})


CREATE_HELP = "create a project"
INFO_HELP = "get information about a project"
UPDATE_HELP = "update a project"
DELETE_HELP = "delete a project"


README_HELP = "show, set or delete the README of a project"
README_SHOW_HELP = """\
Show the README of a project.

Rendered in a terminal; raw Markdown if the output is piped or with --no-verbose.
"""
README_SET_HELP = """\
Set the README of a project from a Markdown file, replacing the current one.

Pass `-` to read from stdin.
"""
README_DELETE_HELP = "delete the README of a project"

readme_typer = typer.Typer(no_args_is_help=True, context_settings={"help_option_names": ["-h", "--help"]})
project_typer.add_typer(readme_typer, name="readme", help=README_HELP)


PROJECT_ARG_HELP = "project id or name"
DEPRECATED_PROJECT_FLAG = "--project/-p"


def _project_query(project: str) -> ProjectQuery:
    project_ids, project_patterns = split_args([project])
    return ProjectQuery(ids=project_ids, patterns=project_patterns)


@project_typer.command(help=CREATE_HELP, cls=CompatCommand)
def create(
    name: Optional[str] = typer.Argument(None, metavar="NAME", help="project name"),
    description: str = typer.Option(..., "--description", "-d", help="project description"),
    project_flag: Optional[str] = typer.Option(None, "--project", "-p", hidden=True),
) -> None:
    name = require(prefer_new(name, project_flag, old=DEPRECATED_PROJECT_FLAG, new="the positional NAME argument"), "NAME")

    client = AuthenticatedClient()
    project_id = kleinkram.core.create_project(client, name, description)

    project_parsed = get_project(client, ProjectQuery(ids=[project_id]))
    print_project_info(project_parsed, pprint=get_shared_state().verbose)


@project_typer.command(help=INFO_HELP, cls=CompatCommand)
def info(
    project: Optional[str] = typer.Argument(None, metavar="PROJECT", help=PROJECT_ARG_HELP),
    project_flag: Optional[str] = typer.Option(None, "--project", "-p", hidden=True),
) -> None:
    project = require(
        prefer_new(project, project_flag, old=DEPRECATED_PROJECT_FLAG, new="the positional PROJECT argument"), "PROJECT"
    )

    client = AuthenticatedClient()
    project_parsed = get_project(client=client, query=_project_query(project))
    print_project_info(project_parsed, pprint=get_shared_state().verbose)


@project_typer.command(help=UPDATE_HELP, cls=CompatCommand)
def update(
    project: Optional[str] = typer.Argument(None, metavar="PROJECT", help=PROJECT_ARG_HELP),
    description: Optional[str] = typer.Option(None, "--description", "-d", help="new project description"),
    new_name: Optional[str] = typer.Option(None, "--name", "-n", help="new project name"),
    project_flag: Optional[str] = typer.Option(None, "--project", "-p", hidden=True),
    new_name_flag: Optional[str] = typer.Option(None, "--new-name", hidden=True),
) -> None:
    project = require(
        prefer_new(project, project_flag, old=DEPRECATED_PROJECT_FLAG, new="the positional PROJECT argument"), "PROJECT"
    )
    new_name = prefer_new(new_name, new_name_flag, old="--new-name", new="--name")
    if description is None and new_name is None:
        raise typer.BadParameter("nothing to update, provide --description or --name")

    client = AuthenticatedClient()
    project_id = get_project(client=client, query=_project_query(project), exact_match=True).id
    kleinkram.core.update_project(client=client, project_id=project_id, description=description, new_name=new_name)

    project_parsed = get_project(client, ProjectQuery(ids=[project_id]))
    print_project_info(project_parsed, pprint=get_shared_state().verbose)


@project_typer.command(help=DELETE_HELP, cls=CompatCommand)
def delete(
    project: Optional[str] = typer.Argument(None, metavar="PROJECT", help=PROJECT_ARG_HELP),
    yes: bool = typer.Option(False, "--yes", "-y", help="delete without asking for confirmation"),
    project_flag: Optional[str] = typer.Option(None, "--project", "-p", hidden=True),
) -> None:
    project = require(
        prefer_new(project, project_flag, old=DEPRECATED_PROJECT_FLAG, new="the positional PROJECT argument"), "PROJECT"
    )

    client = AuthenticatedClient()
    project_parsed = get_project(client=client, query=_project_query(project), strict=True)
    confirm_deletion(f"delete project {project_parsed.name} ({project_parsed.id})", yes=yes, legacy_no_prompt=True)
    kleinkram.core.delete_project(client=client, project_id=project_parsed.id)


@project_typer.command(name="list", help="list projects")
def list_projects(
    projects: Optional[List[str]] = typer.Argument(None, help="project names, ids or patterns"),
    limit: Optional[int] = limit_option(),
) -> None:
    project_ids, project_patterns = split_args(projects or [])
    project_query = ProjectQuery(patterns=project_patterns, ids=project_ids)

    client = AuthenticatedClient()
    listing = get_project_listing(client, project_query, limit=resolve_limit(limit))
    verbose = get_shared_state().verbose
    print_projects(listing.entries, pprint=verbose)
    if verbose:
        print_listing_footer(shown=len(listing.entries), total=listing.total, noun="projects")


def _read_readme(file: Path) -> str:
    try:
        if str(file) == "-":
            data = typer.get_binary_stream("stdin").read()
        else:
            data = file.read_bytes()
    except OSError as e:
        raise typer.BadParameter(f"cannot read {file}: {e.strerror or e}", param_hint="FILE")
    try:
        # files written on Windows may start with a byte order mark
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise typer.BadParameter(f"{file} is not UTF-8 text", param_hint="FILE")


@readme_typer.command(name="show", help=README_SHOW_HELP)
def readme_show(project: str = typer.Argument(..., help=PROJECT_ARG_HELP)) -> None:
    client = AuthenticatedClient()
    project_parsed = get_project(client=client, query=_project_query(project), strict=True)
    content = kleinkram.api.routes.get_project_readme(client, project_parsed.id)
    if content is None:
        typer.echo(f"project {project_parsed.name} has no README", err=True)
        raise typer.Exit(1)

    if get_shared_state().verbose and sys.stdout.isatty():
        Console().print(Markdown(content))
    else:
        print(content, end="" if content.endswith("\n") else "\n")


@readme_typer.command(name="set", help=README_SET_HELP)
def readme_set(
    project: str = typer.Argument(..., help=PROJECT_ARG_HELP),
    file: Path = typer.Argument(..., help="Markdown file, `-` for stdin", allow_dash=True),
) -> None:
    content = _read_readme(file)
    client = AuthenticatedClient()
    project_parsed = get_project(client=client, query=_project_query(project), strict=True)
    kleinkram.core.update_project_readme(client=client, project_id=project_parsed.id, content=content)
    typer.echo(f"updated the README of {project_parsed.name}", err=True)


@readme_typer.command(name="delete", help=README_DELETE_HELP)
def readme_delete(
    project: str = typer.Argument(..., help=PROJECT_ARG_HELP),
    yes: bool = typer.Option(False, "--yes", "-y", help="delete without asking for confirmation"),
) -> None:
    client = AuthenticatedClient()
    project_parsed = get_project(client=client, query=_project_query(project), strict=True)
    confirm_deletion(f"delete the README of project {project_parsed.name} ({project_parsed.id})", yes=yes)
    kleinkram.api.routes._delete_project_readme(client, project_parsed.id)
