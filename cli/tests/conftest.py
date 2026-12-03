"""\
`pytest tests` runs the unit tests only: offline, against a throwaway home
directory, with network access limited to loopback. The end-to-end tests
(marked `e2e`) need the testing stack and run only with `--run-e2e`.
"""

from __future__ import annotations

# The CLI reads the config path (~/.kleinkram.json) when it is imported, so the
# home directory has to be replaced before anything imports kleinkram. pytest
# imports this file before the test modules and the fixture plugins below.
import os
import shutil
import tempfile
from pathlib import Path

_TEST_HOME = tempfile.mkdtemp(prefix="kleinkram-tests-home-")
os.environ["HOME"] = _TEST_HOME
os.environ["USERPROFILE"] = _TEST_HOME  # Path.home() on Windows
for _var in (
    "KLEINKRAM_API_ENDPOINT",
    "KLEINKRAM_S3_ENDPOINT",
    "KLEINKRAM_API_KEY",
    "KLEINKRAM_ACTION_UUID",
):
    os.environ.pop(_var, None)

import pytest  # noqa: E402

import kleinkram.config  # noqa: E402

pytest_plugins = [
    "tests.backend_fixtures",
]

E2E_MARKER = "e2e"

# tests that request one of these talk to the stack, wherever they live
BACKEND_FIXTURES = {"project", "mission", "empty_mission", "action_template"}

# unit tests may serve files to themselves (e.g. tests/mcap_helpers.py)
LOOPBACK_HOSTS = "127.0.0.1,::1"


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--run-e2e",
        action="store_true",
        default=False,
        help="also run the end-to-end tests (marked e2e) against a local testing stack",
    )


def pytest_configure(config: pytest.Config) -> None:
    if not config.pluginmanager.hasplugin("socket"):
        raise pytest.UsageError("pytest-socket is missing, install the dev requirements: pip install -r requirements-dev.txt")


def pytest_sessionstart(session: pytest.Session) -> None:
    # fails if kleinkram was imported before this file replaced the home directory
    if kleinkram.config.CONFIG_PATH.parent != Path(_TEST_HOME):
        raise pytest.UsageError(
            f"the tests would use the real CLI config {kleinkram.config.CONFIG_PATH}: "
            "kleinkram was imported before tests/conftest.py"
        )


def pytest_unconfigure(config: pytest.Config) -> None:
    shutil.rmtree(_TEST_HOME, ignore_errors=True)


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    run_e2e = config.getoption("--run-e2e")
    skip_e2e = pytest.mark.skip(reason="needs the testing stack, pass --run-e2e")

    for item in items:
        if BACKEND_FIXTURES & set(getattr(item, "fixturenames", ())):
            item.add_marker(pytest.mark.e2e)

        if item.get_closest_marker(E2E_MARKER) is None:
            item.add_marker(pytest.mark.allow_hosts(LOOPBACK_HOSTS))
        elif not run_e2e:
            item.add_marker(skip_e2e)
