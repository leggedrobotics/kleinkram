"""\
`copy_files` returns from the server before the data is copied: waiting for it
in the SDK and in `klein file copy` (no server needed).
"""

from __future__ import annotations

from typing import Any
from typing import Dict
from typing import List
from typing import Union
from unittest.mock import MagicMock
from uuid import UUID
from uuid import uuid4

import httpx
import pytest
from typer.testing import CliRunner

import kleinkram
import kleinkram.api.routes
import kleinkram.cli.app
import kleinkram.core
from kleinkram.cli.app import app
from kleinkram.errors import FileCopyError
from kleinkram.errors import FileCopyStatusUnknown
from kleinkram.errors import get_transfer_result
from kleinkram.models import FileState

MISSION = uuid4()
COPY_A = uuid4()
COPY_B = uuid4()

Poll = Union[Dict[UUID, FileState], BaseException]


def http_error(status: int) -> httpx.HTTPStatusError:
    request = httpx.Request("GET", "http://test/files")
    return httpx.HTTPStatusError("error", request=request, response=httpx.Response(status, request=request))


class FakeServer:
    """answers each poll with the next state of the copies and repeats the last one"""

    def __init__(self, polls: List[Poll]) -> None:
        self.polls = polls
        self.polled: List[List[UUID]] = []
        self.sleeps: List[float] = []

    def get_files(self, _client: Any, query: Any) -> List[Any]:
        self.polled.append(list(query.ids))
        poll = self.polls[min(len(self.polled), len(self.polls)) - 1]
        if isinstance(poll, BaseException):
            raise poll
        files = []
        for file_id in query.ids:
            if file_id not in poll:
                continue
            file = MagicMock(id=file_id, state=poll[file_id], state_comment="Copying the data failed")
            file.name = f"{file_id}.bag"
            files.append(file)
        return files


@pytest.fixture
def server(monkeypatch):
    def start(*polls: Poll, copies: List[UUID] = [COPY_A, COPY_B]) -> FakeServer:
        fake = FakeServer(list(polls))
        monkeypatch.setattr(kleinkram.api.routes, "_copy_files", lambda *_: copies)
        monkeypatch.setattr(kleinkram.api.routes, "get_files", fake.get_files)
        monkeypatch.setattr(kleinkram.core.time, "sleep", fake.sleeps.append)
        return fake

    return start


def copy(**kwargs: Any) -> List[UUID]:
    return kleinkram.copy_files([uuid4(), uuid4()], MISSION, client=MagicMock(), **kwargs)


def test_waits_until_all_copies_are_ok(server):
    fake = server(
        {COPY_A: FileState.UPLOADING, COPY_B: FileState.UPLOADING},
        {COPY_A: FileState.OK, COPY_B: FileState.UPLOADING},
        {COPY_B: FileState.OK},
    )

    assert copy() == [COPY_A, COPY_B]

    # one request per poll, only for the copies that are not finished yet
    assert fake.polled == [[COPY_A, COPY_B], [COPY_A, COPY_B], [COPY_B]]


def test_polls_less_often_over_time(server):
    uploading = {COPY_A: FileState.UPLOADING}
    fake = server(*[uploading] * 6, {COPY_A: FileState.OK}, copies=[COPY_A])

    copy()

    assert fake.sleeps == [1, 2, 4, 8, 10, 10]


def test_splits_many_copies_into_several_requests(server):
    copies = [uuid4() for _ in range(150)]
    fake = server({file_id: FileState.OK for file_id in copies}, copies=copies)

    copy()

    assert [len(ids) for ids in fake.polled] == [100, 50]


def test_does_not_wait_if_told_so(server):
    fake = server({})

    assert copy(wait=False) == [COPY_A, COPY_B]

    assert fake.polled == []


def test_failed_copy_raises_with_all_ids_once_the_others_finished(server):
    fake = server(
        {COPY_A: FileState.ERROR, COPY_B: FileState.UPLOADING},
        {COPY_B: FileState.OK},
    )

    with pytest.raises(FileCopyError) as exc:
        copy()

    assert exc.value.file_ids == [COPY_A, COPY_B]
    assert list(exc.value.failed) == [COPY_A]
    assert "Copying the data failed" in str(exc.value)
    assert len(fake.polled) == 2


def test_deleted_copy_counts_as_failed(server):
    server({COPY_A: FileState.OK})

    with pytest.raises(FileCopyError) as exc:
        copy()

    assert list(exc.value.failed) == [COPY_B]


def test_continues_after_a_short_outage(server):
    server(
        httpx.ConnectError("refused"),
        http_error(502),
        {COPY_A: FileState.OK, COPY_B: FileState.OK},
    )

    assert copy() == [COPY_A, COPY_B]


@pytest.mark.parametrize(
    "error, polls",
    [
        (httpx.ConnectError("refused"), kleinkram.core.COPY_POLL_MAX_ERRORS),
        (http_error(401), 1),
    ],
)
def test_failed_poll_says_that_the_copy_continues(server, error, polls):
    fake = server(error)

    with pytest.raises(FileCopyStatusUnknown, match="continue on the server") as exc:
        copy()

    assert exc.value.file_ids == [COPY_A, COPY_B]
    assert exc.value.__cause__ is error
    assert len(fake.polled) == polls


def test_ctrl_c_keeps_the_ids(server):
    server(KeyboardInterrupt())

    with pytest.raises(KeyboardInterrupt, match="continues on the server") as exc:
        copy()

    assert type(exc.value) is KeyboardInterrupt
    assert get_transfer_result(exc.value) == [COPY_A, COPY_B]


# --------------------------------------------------------------------------
# klein file copy
# --------------------------------------------------------------------------


@pytest.fixture
def run(monkeypatch, tmp_path):
    monkeypatch.setattr(kleinkram.cli.app, "check_version_compatibility", lambda: None)
    monkeypatch.setattr(kleinkram.cli.app, "check_config_compatibility", lambda: True)
    monkeypatch.setattr(kleinkram.cli.app, "LOG_DIR", tmp_path)
    monkeypatch.setattr(kleinkram.cli.app, "LOG_FILE", tmp_path / "log")
    monkeypatch.setattr("kleinkram.cli._file.AuthenticatedClient", MagicMock)
    monkeypatch.setattr("kleinkram.cli._file.get_file", lambda *_, **__: MagicMock(id=uuid4()))
    mission = MagicMock(id=MISSION, project_name="project")
    mission.name = "mission"
    monkeypatch.setattr(kleinkram.api.routes, "get_mission", lambda *_, **__: mission)

    try:
        runner = CliRunner(mix_stderr=False)  # type: ignore[call-arg]
    except TypeError:  # click >= 8.2 always keeps stderr separate
        runner = CliRunner()

    def invoke(*args: str) -> Any:
        return runner.invoke(app, ["file", "copy", "a.bag", "b.bag", "--to-mission", "mission", *args])

    return invoke


def test_cli_waits_by_default(server, run):
    fake = server({COPY_A: FileState.OK, COPY_B: FileState.OK})

    result = run()

    assert result.exit_code == 0
    assert "copied 2 file(s) to project/mission" in result.stdout
    assert len(fake.polled) == 1


def test_cli_no_wait(server, run):
    fake = server({})

    result = run("--no-wait")

    assert result.exit_code == 0
    assert "copying 2 file(s) to project/mission" in result.stdout
    assert "copied" not in result.stdout
    assert fake.polled == []


def test_cli_exits_with_1_if_a_copy_failed(server, run):
    server({COPY_A: FileState.ERROR, COPY_B: FileState.OK})

    result = run()

    assert result.exit_code == 1
    assert isinstance(result.exception, FileCopyError)
    assert "copied" not in result.stdout


def test_cli_ctrl_c_says_that_the_copy_continues(server, run):
    server(KeyboardInterrupt())

    result = run()

    assert result.exit_code == 130
    assert "the copy continues on the server" in result.stderr
