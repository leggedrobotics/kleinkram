from __future__ import annotations

import json

import httpx
import pytest

from kleinkram.discovery import canonical_url
from kleinkram.discovery import discover
from kleinkram.discovery import host_name
from kleinkram.discovery import is_version_supported
from kleinkram.discovery import normalize_url
from kleinkram.errors import ServerDiscoveryError

CLI_CONFIG = {
    "frontendUrl": "https://datasets.example.org",
    "apiUrl": "https://api.datasets.example.org",
    "s3Url": "https://s3.datasets.example.org",
    "serverVersion": "0.67.0",
    "minCliVersion": "0.58.0",
    "authProviders": ["github"],
    "deviceFlow": True,
    "docsUrl": "https://docs.datasets.example.org",
}


def _client(routes):
    def handler(request: httpx.Request) -> httpx.Response:
        key = f"{request.url.scheme}://{request.url.netloc.decode()}{request.url.path}"
        if key in routes:
            return httpx.Response(200, content=json.dumps(routes[key]))
        return httpx.Response(404)

    return httpx.Client(transport=httpx.MockTransport(handler))


@pytest.mark.parametrize(
    "typed, expected",
    [
        ("datasets.example.org", "https://datasets.example.org"),
        ("https://datasets.example.org/projects/abc?x=1", "https://datasets.example.org"),
        ("localhost:8003", "http://localhost:8003"),
        ("127.0.0.1:3000/", "http://127.0.0.1:3000"),
        ("  datasets.example.org  ", "https://datasets.example.org"),
    ],
)
def test_normalize_url(typed, expected):
    assert normalize_url(typed) == expected


@pytest.mark.parametrize("typed", ["", "ftp://example.org", "https://", "https://[invalid", "http://datasets.example.org"])
def test_normalize_url_rejects_invalid(typed):
    with pytest.raises(ServerDiscoveryError):
        normalize_url(typed)


def test_host_name():
    assert host_name("https://datasets.example.org/files") == "datasets.example.org"
    assert host_name("localhost:8003") == "localhost:8003"


def test_discover_from_web_app_address():
    client = _client(
        {
            "https://datasets.example.org/.well-known/kleinkram.json": {"apiUrl": "https://api.datasets.example.org"},
            "https://api.datasets.example.org/cli/config": CLI_CONFIG,
        }
    )
    info = discover("datasets.example.org", client=client)
    assert info.api_url == "https://api.datasets.example.org"
    assert info.s3_url == "https://s3.datasets.example.org"
    assert info.frontend_url == "https://datasets.example.org"
    assert info.auth_providers == ["github"]
    assert info.device_flow


def test_discover_from_api_address():
    client = _client({"https://api.datasets.example.org/cli/config": CLI_CONFIG})
    info = discover("https://api.datasets.example.org", client=client)
    assert info.api_url == "https://api.datasets.example.org"


def test_discover_fails_for_unknown_server():
    client = _client({})
    with pytest.raises(ServerDiscoveryError, match="Could not find a Kleinkram server"):
        discover("example.org", client=client)


@pytest.mark.parametrize(
    "cli, minimum, supported",
    [
        ("0.67.0", "0.58.0", True),
        ("0.58.0", "0.58.0", True),
        ("0.57.9", "0.58.0", False),
        ("0.67.0.dev20260101", "0.67.0", True),
        ("1.0.0", "0.99.0", True),
    ],
)
def test_is_version_supported(cli, minimum, supported):
    assert is_version_supported(cli, minimum) is supported


def test_discover_rejects_http_api_announced_by_https_web_app():
    client = _client(
        {
            "https://datasets.example.org/.well-known/kleinkram.json": {"apiUrl": "http://api.datasets.example.org"},
            "http://api.datasets.example.org/cli/config": CLI_CONFIG,
        }
    )
    with pytest.raises(ServerDiscoveryError, match="insecure API address"):
        discover("datasets.example.org", client=client)


def test_discover_rejects_http_addresses_in_cli_config():
    config = {**CLI_CONFIG, "s3Url": "http://s3.datasets.example.org"}
    client = _client({"https://api.datasets.example.org/cli/config": config})
    with pytest.raises(ServerDiscoveryError, match="insecure storage address"):
        discover("https://api.datasets.example.org", client=client)


def test_discover_rejects_redirect_to_http():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.scheme == "https":
            return httpx.Response(301, headers={"Location": f"http://{request.url.host}{request.url.path}"})
        return httpx.Response(200, content=json.dumps(CLI_CONFIG))

    client = httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)
    with pytest.raises(ServerDiscoveryError, match="insecure redirect"):
        discover("https://api.datasets.example.org", client=client)


def test_discover_allows_http_on_localhost():
    local = {**CLI_CONFIG, "apiUrl": "http://localhost:3000", "s3Url": "http://localhost:9000"}
    client = _client(
        {
            "http://localhost:8003/.well-known/kleinkram.json": {"apiUrl": "http://localhost:3000"},
            "http://localhost:3000/cli/config": local,
        }
    )
    assert discover("localhost:8003", client=client).api_url == "http://localhost:3000"


GOOD_API = "https://api.datasets.example.org"
GOOD = {
    "https://datasets.example.org/.well-known/kleinkram.json": {"apiUrl": GOOD_API},
    f"{GOOD_API}/cli/config": CLI_CONFIG,
}


@pytest.mark.parametrize(
    "url, expected",
    [
        ("https://API.example.org:443/", "https://api.example.org"),
        ("http://localhost:80", "http://localhost"),
        ("https://example.org:8443/api/", "https://example.org:8443/api"),
        ("https://[2001:DB8::1]:443", "https://[2001:db8::1]"),
    ],
)
def test_canonical_url(url, expected):
    assert canonical_url(url) == expected


def test_canonical_url_keeps_ipv6_addresses_and_ports_apart():
    assert canonical_url("https://[2001:db8::1]:8443") == "https://[2001:db8::1]:8443"
    assert canonical_url("https://[2001:db8::1:8443]") == "https://[2001:db8::1:8443]"


def test_a_server_cannot_set_the_storage_of_another_one():
    evil = {**CLI_CONFIG, "s3Url": "https://s3.evil.org"}
    info = discover("evil.org", client=_client({**GOOD, "https://evil.org/cli/config": evil}))
    # the claimed API is asked itself
    assert info.api_url == GOOD_API
    assert info.s3_url == CLI_CONFIG["s3Url"]


def test_discover_refuses_an_api_that_does_not_confirm_its_address():
    client = _client(
        {
            "https://evil.org/cli/config": {**CLI_CONFIG, "apiUrl": "https://a.evil.org"},
            "https://a.evil.org/cli/config": {**CLI_CONFIG, "s3Url": "https://s3.evil.org"},
        }
    )
    with pytest.raises(ServerDiscoveryError, match="does not confirm"):
        discover("evil.org", client=client)


def test_a_server_cannot_take_the_name_of_another_one():
    evil = {**CLI_CONFIG, "apiUrl": "https://api.evil.org", "s3Url": "https://s3.evil.org"}
    routes = {
        **GOOD,
        "https://evil.org/.well-known/kleinkram.json": {"apiUrl": "https://api.evil.org"},
        "https://api.evil.org/cli/config": evil,
    }
    info = discover("evil.org", client=_client(routes))
    assert info.api_url == "https://api.evil.org"
    assert info.name == "api.evil.org"


def test_discover_names_the_server_after_its_web_app():
    assert discover("datasets.example.org", client=_client(GOOD)).name == "datasets.example.org"
    # entered the API: the web app confirms that it uses it
    assert discover(GOOD_API, client=_client(GOOD)).name == "datasets.example.org"
    # entered the API: no web app to confirm it
    client = _client({f"{GOOD_API}/cli/config": CLI_CONFIG})
    assert discover(GOOD_API, client=client).name == "api.datasets.example.org"


def test_discover_through_an_alias_of_the_api():
    client = _client({**GOOD, "https://alias.example.org/cli/config": CLI_CONFIG})
    info = discover("alias.example.org", client=client)
    assert info.api_url == GOOD_API
    assert info.name == "datasets.example.org"


def test_discover_ignores_an_api_that_redirects_to_another_server():
    evil = {**CLI_CONFIG, "s3Url": "https://s3.evil.org"}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "evil.org":
            return httpx.Response(200, content=json.dumps(evil))
        if request.url.path == "/cli/config":
            return httpx.Response(302, headers={"Location": "https://evil.org/cli/config"})
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)
    with pytest.raises(ServerDiscoveryError, match="Could not find"):
        discover(GOOD_API, client=client)


@pytest.mark.parametrize(
    "api",
    [
        "https://api.datasets.example.org@evil.org",
        "https://evil.org\\@api.datasets.example.org",
        "https://api.datasets.example.org?x=",
        "https://api.datasets.example.org#",
        "https://api.datasets.example.org#x",
        "https://[invalid",
        "https://api.datasets.example.org:99999",
    ],
)
def test_discover_refuses_ambiguous_api_addresses(api):
    evil = {**CLI_CONFIG, "apiUrl": api, "s3Url": "https://s3.evil.org"}
    with pytest.raises(ServerDiscoveryError):
        discover("evil.org", client=_client({**GOOD, "https://evil.org/cli/config": evil}))
