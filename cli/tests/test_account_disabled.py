from __future__ import annotations

from pathlib import Path
from typing import List

import httpx
import pytest

import kleinkram.config
from kleinkram.api.client import COOKIE_AUTH_TOKEN
from kleinkram.api.client import COOKIE_REFRESH_TOKEN
from kleinkram.api.client import AuthenticatedClient
from kleinkram.config import Config
from kleinkram.config import Credentials
from kleinkram.config import Endpoint
from kleinkram.config import save_config
from kleinkram.errors import AccountDisabled
from kleinkram.errors import NotAuthenticated

DISABLED = {
    "statusCode": 401,
    "message": "Your Kleinkram account is disabled. If you think this is a mistake, contact an administrator.",
    "code": "user_disabled",
}


def _config(tmp_path: Path, credentials: Credentials) -> Path:
    path = tmp_path / ".kleinkram.json"
    config = Config(
        endpoints={"local": Endpoint("local", "http://localhost:3000", "http://localhost:9000")},
        endpoint_credentials={"local": credentials},
        selected_endpoint="local",
    )
    save_config(config, path)
    kleinkram.config.LOADED_CONFIGS.pop(path, None)
    return path


@pytest.fixture
def session_config(tmp_path: Path):
    path = _config(tmp_path, Credentials(auth_token="old-access", refresh_token="ks1.r0"))
    yield path
    kleinkram.config.LOADED_CONFIGS.pop(path, None)


def test_if_the_account_is_disabled_should_raise_account_disabled_without_refreshing(session_config: Path):
    paths: List[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        return httpx.Response(401, json=DISABLED)

    with AuthenticatedClient(config_path=session_config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AccountDisabled, match="account is disabled"):
            client.get("/users/me")

    assert "/auth/refresh-token" not in paths


def test_if_the_refresh_says_the_account_is_disabled_should_raise_account_disabled(session_config: Path):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/auth/refresh-token":
            return httpx.Response(401, json={"message": DISABLED["message"], "code": "user_disabled"})
        return httpx.Response(401, json={"statusCode": 401, "message": "Session ended"})

    with AuthenticatedClient(config_path=session_config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AccountDisabled):
            client.get("/users/me")


def test_if_a_session_simply_ended_should_still_ask_to_log_in(session_config: Path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"statusCode": 401, "message": "Session ended"})

    with AuthenticatedClient(config_path=session_config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(NotAuthenticated) as raised:
            client.get("/users/me")
    assert type(raised.value) is NotAuthenticated


def test_if_the_account_is_disabled_between_refresh_and_retry_should_raise_account_disabled(session_config: Path):
    requests_to_me = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal requests_to_me
        if request.url.path == "/auth/refresh-token":
            return httpx.Response(
                200,
                headers=[
                    ("set-cookie", f"{COOKIE_AUTH_TOKEN}=new-access; Path=/"),
                    ("set-cookie", f"{COOKIE_REFRESH_TOKEN}=ks1.r1; Path=/"),
                ],
            )
        requests_to_me += 1
        if requests_to_me == 1:
            return httpx.Response(401, json={"statusCode": 401, "message": "Session ended"})
        return httpx.Response(401, json=DISABLED)

    with AuthenticatedClient(config_path=session_config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AccountDisabled):
            client.get("/users/me")


def test_account_disabled_should_be_caught_where_not_authenticated_is():
    assert issubclass(AccountDisabled, NotAuthenticated)


def test_if_the_owner_of_an_api_key_is_disabled_should_show_the_server_message(tmp_path: Path):
    path = _config(tmp_path, Credentials(api_key="kkp_example"))
    message = "This API key was revoked because its owner is disabled. Create a new key as another user and replace it."

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"statusCode": 401, "message": message, "code": "user_disabled"})

    try:
        with AuthenticatedClient(config_path=path, transport=httpx.MockTransport(handler)) as client:
            with pytest.raises(AccountDisabled, match="owner is disabled"):
                client.get("/files")
    finally:
        kleinkram.config.LOADED_CONFIGS.pop(path, None)
