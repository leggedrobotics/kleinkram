from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path
from secrets import token_hex
from urllib.parse import urlparse

import httpx
import pytest

from kleinkram import create_mission
from kleinkram import create_project
from kleinkram import create_template
from kleinkram import delete_project
from kleinkram import get_template
from kleinkram import list_missions
from kleinkram import list_projects
from kleinkram import upload
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.query import ExecutionQuery
from kleinkram.api.routes import get_executions
from kleinkram.config import CONFIG_PATH
from kleinkram.config import LOADED_CONFIGS
from kleinkram.core import cancel_execution

# we expect the mission files to be in this folder that is not commited to the repo
DATA_PATH = Path(__file__).parent / "data"
DATA_FILES = [
    DATA_PATH / "10_KB.bag",
    DATA_PATH / "50_KB.bag",
    DATA_PATH / "1_MB.bag",
    DATA_PATH / "17_MB.bag",
    DATA_PATH / "125_MB.bag",
]

PROJECT_DESCRIPTION = "This is a test project"


# the end-to-end tests run only against a testing stack on this machine
E2E_URL_ENV = "KLEINKRAM_E2E_URL"
DEFAULT_E2E_URL = "http://localhost:3000"
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

WAIT_BEFORE_DELETION = 5

# a mission can't be deleted while one of its actions still runs
UNFINISHED_EXECUTION_STATES = {"PENDING", "STARTING", "PROCESSING", "STOPPING"}
DELETION_TIMEOUT = 120


def _delete_project_after_its_executions(project_id) -> None:
    """\
    cancels the executions the tests left running, then deletes the project;
    the deletion is refused (409) until the workers have stopped their
    containers, so it is retried for a while
    """
    client = AuthenticatedClient()
    for execution in get_executions(client, ExecutionQuery(project_uuid=project_id)):
        if execution.state in UNFINISHED_EXECUTION_STATES:
            try:
                cancel_execution(client=client, execution_id=execution.uuid)
            except httpx.HTTPError:
                pass  # finished meanwhile

    deadline = time.monotonic() + DELETION_TIMEOUT
    while True:
        try:
            delete_project(project_id)
            return
        except httpx.HTTPStatusError as error:
            if error.response.status_code != 409:
                raise
            if time.monotonic() > deadline:
                left = [f"{e.uuid} {e.state}" for e in get_executions(client, ExecutionQuery(project_uuid=project_id))]
                raise AssertionError(f"project still blocked: {error.response.text}; executions: {left}") from error
            time.sleep(WAIT_BEFORE_DELETION)


@pytest.fixture(scope="session")
def e2e_login():
    """\
    logs in as the admin user of the fake OAuth provider of the local testing
    stack; the config goes to the throwaway home directory of the test session
    """
    url = os.environ.get(E2E_URL_ENV, DEFAULT_E2E_URL)
    if urlparse(url).hostname not in LOCAL_HOSTS:
        pytest.exit(
            f"refusing to run the end-to-end tests against {url}: {E2E_URL_ENV} must point to a "
            f"testing stack on this machine ({', '.join(sorted(LOCAL_HOSTS))})",
            returncode=pytest.ExitCode.USAGE_ERROR,
        )

    result = subprocess.run(
        [sys.executable, "-m", "kleinkram", "login", url, "--oauth-provider", "fake-oauth", "--user", "1"],
        cwd=str(Path(__file__).parent.parent),  # run from the cli root
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        pytest.fail(
            f"failed to log in to the testing stack at {url} (is it running?)\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )
    # the login ran in a subprocess; drop the config this process may have cached before
    LOADED_CONFIGS.pop(CONFIG_PATH, None)


# Session fixtures that contact the stack must request e2e_login themselves:
# pytest sets them up before this function-scoped fixture.
@pytest.fixture(autouse=True)
def _login_for_e2e(request):
    if request.node.get_closest_marker("e2e") is not None:
        request.getfixturevalue("e2e_login")


@pytest.fixture(scope="session")
def project(e2e_login):
    project_name = token_hex(8)

    create_project(project_name, description="This is a test project")
    project = list_projects(project_names=[project_name])[0]

    yield project

    time.sleep(WAIT_BEFORE_DELETION)
    _delete_project_after_its_executions(project.id)


@pytest.fixture
def mission(project):
    mission_name = token_hex(8)
    upload(
        mission_name=mission_name,
        project_id=project.id,
        files=DATA_FILES,
        create=True,
    )
    mission = list_missions(project_ids=[project.id], mission_names=[mission_name])[0]

    yield mission


@pytest.fixture
def empty_mission(project):
    mission_name = token_hex(8)
    create_mission(mission_name, project.id, metadata={})
    mission = list_missions(project_ids=[project.id], mission_names=[mission_name])[0]

    yield mission


@pytest.fixture
def action_template(empty_mission):
    template_name = token_hex(8)
    template_id = create_template(
        name=template_name,
        description="This is a test template",
        docker_image="ubuntu:latest",
        cpu_cores=1,
        cpu_memory_gb=1,
        gpu_memory_gb=-1,
        max_runtime_minutes=60,
    )
    template = get_template(template_id)

    yield template
