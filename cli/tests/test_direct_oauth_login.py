"""\
the browserless fake-oauth login (`klein login --oauth-provider fake-oauth --user N`)
against a local server that takes the steps of the API and of fake-oauth
"""

from __future__ import annotations

import socket
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler
from http.server import ThreadingHTTPServer
from typing import Any
from typing import Iterator
from typing import List

import pytest

import kleinkram.auth
from kleinkram.auth import _direct_oauth_auth

BINDING = "login-binding"


class FakeLoginServer(ThreadingHTTPServer):
    seen_users: List[str]
    tokens_for_binding_only: bool = True


class Handler(BaseHTTPRequestHandler):
    server: FakeLoginServer

    def log_message(self, *args: Any) -> None:
        pass

    def _redirect(self, location: str, cookies: List[str]) -> None:
        self.send_response(302)
        self.send_header("Location", location)
        for cookie in cookies:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()

    def do_GET(self) -> None:
        url = urllib.parse.urlparse(self.path)
        query = dict(urllib.parse.parse_qsl(url.query))
        base = f"http://127.0.0.1:{self.server.server_address[1]}"

        if url.path == "/auth/fake-oauth":
            self._redirect(f"{base}/provider/authorize?client=kleinkram", [f"oauthlogin={BINDING}; Secure; HttpOnly"])
        elif url.path == "/provider/authorize":
            self.server.seen_users.append(query.get("user", ""))
            self._redirect(f"{base}/auth/fake-oauth/callback?code=abc", [])
        elif url.path == "/auth/fake-oauth/callback":
            if self.server.tokens_for_binding_only and self.headers.get("Cookie") != f"oauthlogin={BINDING}":
                self.send_response(403)
                self.end_headers()
                return
            self._redirect(f"{base}/", ["authtoken=access; HttpOnly", "refreshtoken=refresh; HttpOnly"])
        else:
            self.send_response(404)
            self.end_headers()


@pytest.fixture
def server() -> Iterator[FakeLoginServer]:
    server = FakeLoginServer(("127.0.0.1", 0), Handler)
    server.seen_users = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
def saved(monkeypatch) -> List[Any]:
    """credentials the login saved"""
    configs: List[Any] = []

    class FakeConfig:
        credentials = None

    monkeypatch.setattr(kleinkram.auth, "get_config", FakeConfig)
    monkeypatch.setattr(kleinkram.auth, "save_config", lambda config: configs.append(config.credentials))
    return configs


def _endpoint(server: FakeLoginServer) -> str:
    return f"http://127.0.0.1:{server.server_address[1]}"


def test_should_save_the_tokens_the_callback_sets(server: FakeLoginServer, saved: List[Any]):
    _direct_oauth_auth(endpoint=_endpoint(server), provider="fake-oauth", user="2")

    assert saved[0].auth_token == "access"
    assert saved[0].refresh_token == "refresh"


def test_should_pass_the_user_on_to_the_provider(server: FakeLoginServer, saved: List[Any]):
    _direct_oauth_auth(endpoint=_endpoint(server), provider="fake-oauth", user="2")

    assert server.seen_users == ["2"]


def test_if_the_callback_refuses_the_login_nothing_is_saved(server: FakeLoginServer, saved: List[Any], monkeypatch):
    monkeypatch.setattr(kleinkram.auth, "OAUTH_LOGIN_COOKIE", "another-cookie")

    with pytest.raises(RuntimeError, match="Expected redirect from callback, got 403"):
        _direct_oauth_auth(endpoint=_endpoint(server), provider="fake-oauth", user="2")
    assert saved == []


def test_if_the_server_is_unreachable_the_login_fails(saved: List[Any]):
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        port = unused.getsockname()[1]

    with pytest.raises(RuntimeError, match="OAuth flow failed"):
        _direct_oauth_auth(endpoint=f"http://127.0.0.1:{port}", provider="fake-oauth", user="2")
    assert saved == []

