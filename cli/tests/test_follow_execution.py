from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

import pytest

import kleinkram.printing


@pytest.mark.parametrize(
    ("state", "exit_code"),
    [("DONE", 0), ("FAILED", 1), ("UNPROCESSABLE", 1), ("CANCELED", 1), ("CANCELLED", 1)],
)
def test_follow_stops_at_terminal_state(monkeypatch, state: str, exit_code: int) -> None:
    """`CANCELLED` is what older servers send for a canceled execution"""
    monkeypatch.setattr(kleinkram.api.routes, "get_execution", lambda _client, _uuid: SimpleNamespace(state=state))
    monkeypatch.setattr(kleinkram.printing, "generate_live_layout", lambda _execution: "")
    monkeypatch.setattr(kleinkram.printing.time, "sleep", lambda _seconds: pytest.fail("polled a terminal execution"))

    assert kleinkram.printing.follow_execution_logs(None, uuid4()) == exit_code
