"""\
the local callback port of the browser login (`klein login --oauth-provider`):
it listens on this machine only and takes the tokens of its own login only
"""

from __future__ import annotations

import threading
import urllib.parse
from typing import Any
from typing import Dict
from typing import List
from typing import Optional

import httpx
import pytest

import kleinkram.auth
from kleinkram.auth import CallbackServer
from kleinkram.auth import LoginFailed
from kleinkram.auth import _callback_login
from kleinkram.auth import _create_callback_server
from kleinkram.auth import _server_passes_nonce


@pytest.fixture
def saved(monkeypatch) -> List[Any]:
    """credentials the callback saved"""
    configs: List[Any] = []

    class FakeConfig:
        credentials = None

    monkeypatch.setattr(kleinkram.auth, "get_config", FakeConfig)
    monkeypatch.setattr(kleinkram.auth, "save_config", lambda config: configs.append(config.credentials))
    return configs


@pytest.fixture
def server():
    server, _ = _create_callback_server(0)
    yield server
    server.server_close()


def _callback(server: CallbackServer, nonce: Optional[str]) -> int:
    """open the callback like the browser would and return the status code"""
    query: Dict[str, str] = {"authtoken": "access", "refreshtoken": "refresh"}
    if nonce is not None:
        query["nonce"] = nonce
    port = server.server_address[1]
    handled = threading.Thread(target=server.handle_request)
    handled.start()
    response = httpx.get(f"http://127.0.0.1:{port}/cli/callback?{urllib.parse.urlencode(query)}")
    handled.join(timeout=5)
    return response.status_code


def test_should_listen_on_the_loopback_interface_only(server: CallbackServer):
    assert server.server_address[0] == "127.0.0.1"


def test_should_save_the_tokens_of_a_callback_with_this_logins_nonce(server: CallbackServer, saved: List[Any]):
    server.expect_nonce = True

    assert _callback(server, server.nonce) == 200
    assert server.auth_completed
    assert saved[0].refresh_token == "refresh"


def test_if_the_nonce_does_not_match_the_tokens_are_refused_and_the_login_keeps_waiting(
    server: CallbackServer, saved: List[Any]
):
    server.expect_nonce = True

    assert _callback(server, "another-login") == 400
    assert not server.auth_completed and server.auth_error is None
    assert saved == []

    assert _callback(server, server.nonce) == 200
    assert server.auth_completed


def test_if_the_server_passes_the_nonce_on_a_callback_without_one_is_refused(server: CallbackServer, saved: List[Any]):
    server.expect_nonce = True

    assert _callback(server, None) == 400
    assert saved == []


def test_if_the_server_does_not_pass_the_nonce_on_a_callback_without_one_is_accepted(server: CallbackServer, saved: List[Any]):
    server.expect_nonce = False

    assert _callback(server, None) == 200
    assert saved[0].auth_token == "access"


def test_should_start_the_login_with_the_port_state_and_the_nonce(monkeypatch):
    started: Dict[str, Any] = {}

    def browser_auth(*, url: str, server: CallbackServer) -> None:
        started["url"], started["server"] = url, server
        server.server_close()

    monkeypatch.setattr(kleinkram.auth, "_browser_auth", browser_auth)
    monkeypatch.setattr(kleinkram.auth, "_server_passes_nonce", lambda api: True)

    _callback_login(api="http://localhost:3000", provider="fake-oauth", user="2")

    server = started["server"]
    url = urllib.parse.urlparse(started["url"])
    query = dict(urllib.parse.parse_qsl(url.query))
    assert url.path == "/auth/fake-oauth"
    assert query == {"state": f"cli-port-{server.server_address[1]}", "cli_nonce": server.nonce, "user": "2"}
    assert server.expect_nonce


@pytest.mark.parametrize(
    "answer, expected",
    [
        (httpx.Response(200, json={"apiUrl": "x", "callbackNonce": True}), True),
        (httpx.Response(200, json={"apiUrl": "x", "deviceFlow": True}), False),
        (httpx.Response(404), False),
    ],
)
def test_should_expect_the_nonce_only_from_servers_that_pass_it_on(monkeypatch, answer: httpx.Response, expected: bool):
    real_client = httpx.Client
    monkeypatch.setattr(
        kleinkram.auth.httpx,
        "Client",
        lambda **kwargs: real_client(transport=httpx.MockTransport(lambda request: answer), **kwargs),
    )

    assert _server_passes_nonce("http://localhost:3000") is expected


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(503),
        httpx.Response(200, text="<html>maintenance</html>"),
        httpx.Response(200, json=["not", "a", "config"]),
    ],
)
def test_if_the_server_answer_is_unclear_the_login_stops(monkeypatch, answer: httpx.Response):
    real_client = httpx.Client
    monkeypatch.setattr(
        kleinkram.auth.httpx,
        "Client",
        lambda **kwargs: real_client(transport=httpx.MockTransport(lambda request: answer), **kwargs),
    )

    with pytest.raises(LoginFailed):
        _server_passes_nonce("http://localhost:3000")


def test_if_the_server_cannot_be_reached_the_login_stops(monkeypatch):
    def unreachable(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out", request=request)

    real_client = httpx.Client
    monkeypatch.setattr(
        kleinkram.auth.httpx,
        "Client",
        lambda **kwargs: real_client(transport=httpx.MockTransport(unreachable), **kwargs),
    )

    with pytest.raises(LoginFailed):
        _server_passes_nonce("http://localhost:3000")
