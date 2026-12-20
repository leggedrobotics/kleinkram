from __future__ import annotations

import os
import platform
import secrets
import socket
import sys
import time
import urllib.parse
import webbrowser
from getpass import getpass
from http.server import BaseHTTPRequestHandler
from http.server import HTTPServer
from typing import Callable
from typing import Dict
from typing import List
from typing import Optional

import httpx
from rich.console import Console

from kleinkram._version import __version__
from kleinkram.api.retry import describe_error
from kleinkram.config import CONFIG_PATH
from kleinkram.config import Config
from kleinkram.config import Credentials
from kleinkram.config import Endpoint
from kleinkram.config import add_endpoint
from kleinkram.config import find_endpoint_by_api
from kleinkram.config import get_config
from kleinkram.config import refuse_with_env_override
from kleinkram.config import save_config
from kleinkram.discovery import CLI_CONFIG_PATH
from kleinkram.discovery import CLI_VERSION_HEADER
from kleinkram.discovery import DISCOVERY_TIMEOUT
from kleinkram.discovery import ServerInfo
from kleinkram.discovery import canonical_url
from kleinkram.discovery import discover
from kleinkram.discovery import is_version_supported
from kleinkram.discovery import require_secure
from kleinkram.errors import AccountDisabled
from kleinkram.errors import NoEndpointConfigured
from kleinkram.errors import NotAuthenticated
from kleinkram.errors import ServerDiscoveryError
from kleinkram.errors import UpdateCLIVersion

DEFAULT_CALLBACK_PORT = 8000
CLI_CALLBACK_ENDPOINT = "/cli/callback"
OAUTH_SLUG = "/auth/"
# binds a browser login to the client that started it (set by the API)
OAUTH_LOGIN_COOKIE = "oauthlogin"
AUTH_TOKEN_FETCH_ERROR = "Failed to fetch authentication tokens."
CALLBACK_HOST = "127.0.0.1"
CALLBACK_NONCE_PARAMETER = "nonce"
CALLBACK_REFUSED = "This address does not belong to the running `klein login`."


def _has_browser() -> bool:
    """\
    whether a graphical browser can be opened on this machine

    `webbrowser` happily picks a text browser (lynx, w3m) over SSH, which would
    take over the terminal, so a Linux machine without a display counts as
    headless.
    """
    if sys.platform.startswith("linux") and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        return False
    try:
        webbrowser.get()
        return True
    except webbrowser.Error:
        return False


class CallbackServer(HTTPServer):
    """\
    the local port a browser login sends its tokens to

    It takes the tokens of the login it was started for: the callback carries
    the value this login put into its start address. Servers that do not pass
    that value on are known from their `/cli/config` (`expect_nonce`).
    """

    nonce: str
    expect_nonce: bool
    auth_completed: bool
    auth_error: Optional[str]

    def __init__(self, port: int) -> None:
        # the browser runs on this machine: no other host needs to reach the port
        super().__init__((CALLBACK_HOST, port), OAuthCallbackHandler)
        self.nonce = secrets.token_urlsafe(32)
        self.expect_nonce = False
        self.auth_completed = False
        self.auth_error = None

    def accepts(self, params: Dict[str, List[str]]) -> bool:
        nonce = params.get(CALLBACK_NONCE_PARAMETER)
        if nonce is None:
            return not self.expect_nonce
        return secrets.compare_digest(nonce[0].encode(), self.nonce.encode())


class OAuthCallbackHandler(BaseHTTPRequestHandler):
    server: CallbackServer

    def _respond(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-type", content_type)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != CLI_CALLBACK_ENDPOINT:
            self._respond(404, "text/plain", b"Invalid path")
            return

        params = urllib.parse.parse_qs(parsed.query)
        auth_token = params.get("authtoken")
        refresh_token = params.get("refreshtoken")
        # anything else keeps the login waiting for its own callback
        if not auth_token or not refresh_token or not self.server.accepts(params):
            self._respond(400, "text/plain", CALLBACK_REFUSED.encode("utf-8"))
            return

        try:
            creds = Credentials(auth_token=auth_token[0], refresh_token=refresh_token[0])
            config = get_config()
            config.credentials = creds
            save_config(config)
            self.server.auth_completed = True
        except Exception:
            self._respond(500, "text/plain", AUTH_TOKEN_FETCH_ERROR.encode("utf-8"))
            self.server.auth_error = AUTH_TOKEN_FETCH_ERROR
            return

        self._respond(200, "text/html", b"Authentication successful. You can close this window.")

    def log_message(self, *args, **kwargs):
        _ = args, kwargs
        pass  # suppress logging


def _browser_auth(*, url: str, server: CallbackServer) -> None:
    server.auth_completed = False
    server.auth_error = None
    webbrowser.open(url)

    try:
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            server.timeout = max(0.1, remaining)
            server.handle_request()
            if server.auth_error:
                raise RuntimeError(server.auth_error)
            if server.auth_completed:
                break
    finally:
        server.server_close()

    if not server.auth_completed:
        raise RuntimeError("Authentication timed out or failed. Please try again.")
    print(f"Authentication complete. Tokens saved to {CONFIG_PATH}.")


def _create_callback_server(preferred_port: int = DEFAULT_CALLBACK_PORT) -> tuple[CallbackServer, int]:
    try:
        server = CallbackServer(preferred_port)
    except OSError:
        server = CallbackServer(0)  # any free port
    return server, int(server.server_address[1])


def _server_passes_nonce(api: str) -> bool:
    """\
    whether the server passes `cli_nonce` on to the callback (it says so in `/cli/config`)

    Only an answer from the server counts as "no": servers older than 0.67 have
    no `/cli/config` (404), newer ones without the field answer without it.
    Anything else stops the login, which can simply be started again.
    """
    try:
        with httpx.Client(timeout=DISCOVERY_TIMEOUT, headers={CLI_VERSION_HEADER: __version__}) as client:
            response = client.get(f"{api}{CLI_CONFIG_PATH}")
        if response.status_code == 404:
            return False
        response.raise_for_status()
        config = response.json()
    except (httpx.HTTPError, ValueError) as e:
        raise LoginFailed(f"Could not ask {api} how to log in ({describe_error(e)}). Please try again.") from None
    if not isinstance(config, dict):
        raise LoginFailed(f"{api} gave an unexpected answer to {CLI_CONFIG_PATH}. Please try again.")
    return config.get("callbackNonce") is True


def _direct_oauth_auth(*, endpoint: str, provider: str, user: str) -> None:
    """
    Log in as a fake-oauth user without a browser (development and tests).

    Takes the same steps as a browser: start the login at the API, which ties
    it to this client with a cookie and a random `state`; let fake-oauth log
    in `user`; finish at the API's callback with that cookie. A callback the
    API did not see start is refused.
    """
    import requests

    print(f"Authenticating as user {user} with {provider}...")

    redirects = (301, 302, 303, 307, 308)
    try:
        # Step 1: start the login at the API
        start = requests.get(
            f"{endpoint}{OAUTH_SLUG}{provider}",
            params={"state": "cli-direct", "user": user},
            allow_redirects=False,
        )
        provider_url = start.headers.get("Location")
        if start.status_code not in redirects or not provider_url:
            raise RuntimeError(f"Expected a redirect to the OAuth provider, got {start.status_code}")

        # the cookie is `Secure`, and requests does not send those back over
        # http://localhost, so it is passed on by hand (servers older than
        # 0.67 set none)
        binding = start.cookies.get(OAUTH_LOGIN_COOKIE)

        # Step 2: fake-oauth logs in `user` and redirects back with a code
        # (older servers do not pass `user` on)
        parsed = urllib.parse.urlparse(provider_url)
        query = dict(urllib.parse.parse_qsl(parsed.query))
        query.setdefault("user", user)
        provider_url = urllib.parse.urlunparse(parsed._replace(query=urllib.parse.urlencode(query)))
        authorized = requests.get(provider_url, allow_redirects=False)
        callback_url = authorized.headers.get("Location")
        if authorized.status_code not in redirects or not callback_url:
            raise RuntimeError(f"Expected a redirect from the OAuth provider, got {authorized.status_code}")

        print("Received authorization code, exchanging for tokens...")

        # Step 3: finish the login at the API, which sets the tokens as cookies
        session = requests.Session()
        callback_response = session.get(
            callback_url,
            headers={"Cookie": f"{OAUTH_LOGIN_COOKIE}={binding}"} if binding else {},
            allow_redirects=False,
        )
        if callback_response.status_code not in redirects:
            raise RuntimeError(f"Expected redirect from callback, got {callback_response.status_code}")

        auth_token = session.cookies.get("authtoken")
        refresh_token = session.cookies.get("refreshtoken")

        if not auth_token or not refresh_token:
            location = callback_response.headers.get("Location", "")
            raise RuntimeError(f"Failed to get tokens from callback response ({location})")

        # Save tokens
        config = get_config()
        config.credentials = Credentials(auth_token=auth_token, refresh_token=refresh_token)
        save_config(config)
        print(f"Authentication complete. Tokens saved to {CONFIG_PATH}.")

    except requests.RequestException as e:
        raise RuntimeError(f"OAuth flow failed: {e}")


DEVICE_PATH = "/cli/device"
DEVICE_TOKEN_PATH = "/cli/device/token"
SLOW_DOWN_STEP = 5


class LoginFailed(Exception): ...


class DeviceLoginUnsupported(Exception):
    """the server is older than 0.67 and has no `/cli/device`"""


LEGACY_DEFAULT_PROVIDER = "google"


def _legacy_headless_auth(*, url: str) -> Credentials:
    """\
    login for servers older than 0.67 without a browser on this machine: the
    server shows the two tokens after login, the user pastes them here
    """
    console = _console()
    console.print("Open this address in a browser on any device and log in:")
    console.print(f"  [blue]{url}[/blue]")
    console.print("Then paste the two tokens the page shows.")
    auth_token = getpass("authentication token: ").strip()
    refresh_token = getpass("refresh token: ").strip()
    if not auth_token or not refresh_token:
        raise LoginFailed("Both tokens are needed to log in.")
    return Credentials(auth_token=auth_token, refresh_token=refresh_token)


def _callback_login(*, api: str, provider: str, user: Optional[str]) -> None:
    """log in through a local callback port, the browser flow every server version supports"""
    expect_nonce = _server_passes_nonce(api)
    server, callback_port = _create_callback_server()
    server.expect_nonce = expect_nonce
    # `state` stays as servers of every version understand it; older ones ignore `cli_nonce`
    query = {"state": f"cli-port-{callback_port}", "cli_nonce": server.nonce}
    if user is not None:
        query["user"] = user
    oauth_url = f"{api}{OAUTH_SLUG}{provider}?{urllib.parse.urlencode(query)}"
    _browser_auth(url=oauth_url, server=server)


def _console() -> Console:
    return Console(file=sys.stderr, highlight=False)


def _confirm_replace(name: str, *, old_api: str, new_api: str) -> None:
    if sys.stdin.isatty():
        print(
            f"The saved server {name} uses the API {old_api}, but this one uses {new_api}.",
            file=sys.stderr,
        )
        if input("Replace it and remove its login? [y/N] ").strip().lower() in ("y", "yes"):
            return
    raise ServerDiscoveryError(
        f"The saved server {name} was kept: it uses the API {old_api}, not {new_api}.\n"
        f"If it moved, remove it with `klein host remove {name}` and log in again."
    )


def add_server(url: str, *, config: Optional[Config] = None) -> ServerInfo:
    """\
    discover the server behind `url`, save it and make it the active host

    A server that is already saved under another name (e.g. `prod` from an older
    CLI) keeps that name and its login.
    """
    config = config or get_config()
    console = _console()
    console.print(f"[dim]→ Checking {url} …[/dim]")
    info = discover(url)

    if not is_version_supported(__version__, info.min_cli_version):
        console.print(f"[red]This server needs CLI version {info.min_cli_version} or newer, " f"you have {__version__}.[/red]")
        raise UpdateCLIVersion()

    name = find_endpoint_by_api(config, info.api_url) or info.name

    # a saved server of the same name with another API is a different server:
    # it is only replaced on request, and its login is never sent to the new address
    previous = config.endpoints.get(name)
    if previous is not None and canonical_url(previous.api) != canonical_url(info.api_url):
        _confirm_replace(name, old_api=previous.api, new_api=info.api_url)
        config.endpoint_credentials.pop(name, None)
        console.print(f"[yellow]  {name} now points to a different API; its saved login was removed.[/yellow]")

    add_endpoint(config, Endpoint(name, info.api_url, info.s3_url))

    console.print(f"  [green]✓[/green] Kleinkram [bold]{name}[/bold]  [dim]server {info.server_version}[/dim]")
    console.print(f"  [dim]  api  {info.api_url}[/dim]")
    console.print(f"  [dim]  s3   {info.s3_url}[/dim]")
    return info


def _resolve_server(url: Optional[str], config: Config) -> None:
    if url is not None:
        add_server(url, config=config)
        return
    if config.has_endpoint:
        return
    if sys.stdin.isatty():
        entered = input("Address of your Kleinkram server (as opened in the browser): ").strip()
        if entered:
            add_server(entered, config=config)
            return
    raise NoEndpointConfigured()


def _device_client(api: str) -> httpx.Client:
    return httpx.Client(base_url=api, timeout=30.0, headers={CLI_VERSION_HEADER: __version__})


def _device_auth(
    *,
    api: str,
    open_browser: bool,
    sleep: Callable[[float], None] = time.sleep,
) -> Credentials:
    """\
    log in by approving a short code in the web app (RFC 8628 style)

    Works the same on a laptop (the page opens by itself) and over SSH (the
    user opens the page on any other device).
    """
    console = _console()
    with _device_client(api) as client:
        response = client.post(
            DEVICE_PATH,
            json={
                "hostname": socket.gethostname()[:255],
                "platform": f"{platform.system()} {platform.machine()}".strip()[:255],
                "cliVersion": __version__,
            },
        )
        if response.status_code == 404:
            raise DeviceLoginUnsupported()
        response.raise_for_status()
        authorization = response.json()

        user_code = authorization["userCode"]
        verification_uri = require_secure(authorization["verificationUri"], what="login page")
        complete_uri = require_secure(authorization["verificationUriComplete"], what="login page")
        interval = float(authorization.get("interval", 5))
        deadline = time.monotonic() + float(authorization.get("expiresIn", 600))

        opened = open_browser and webbrowser.open(complete_uri)
        if opened:
            console.print("\nOpening your browser to approve this login…")
            console.print(f"[dim]  If nothing opens, visit [/dim][blue]{complete_uri}[/blue]")
            console.print(f"[dim]  and check that it shows the code [/dim][bold]{user_code}[/bold]")
        else:
            console.print("\nOn any device, open:")
            console.print(f"  [blue]{verification_uri}[/blue]")
            console.print("and enter the code:\n")
            console.print(f"        [bold]{user_code}[/bold]\n")

        minutes = max(1, round((deadline - time.monotonic()) / 60))
        console.print(f"[dim]Waiting for approval (expires in {minutes} min, Ctrl+C to cancel)…[/dim]")

        while time.monotonic() < deadline:
            sleep(interval)
            poll = client.post(DEVICE_TOKEN_PATH, json={"deviceCode": authorization["deviceCode"]})
            poll.raise_for_status()
            result = poll.json()
            status = result.get("status")

            if status == "approved":
                return Credentials(auth_token=result["authToken"], refresh_token=result["refreshToken"])
            if status == "slow_down":
                interval += SLOW_DOWN_STEP
            elif status == "denied":
                raise LoginFailed("The login was denied in the browser.")
            elif status == "expired":
                break

    raise LoginFailed("The login code expired. Run `klein login` again.")


def _print_signed_in(config: Config) -> None:
    from kleinkram.api.client import AuthenticatedClient

    console = _console()
    try:
        client = AuthenticatedClient()
        me = client.get("/users/me")
        me.raise_for_status()
        user = me.json()
        who = f"[bold]{user.get('name', '')}[/bold] ({user.get('email', '')})"
    except Exception:
        who = "your account"
    console.print(f"[green]✓[/green] Signed in as {who} on [bold]{config.selected_endpoint}[/bold]")


def _print_key_summary() -> None:
    """\
    what a personal key reaches, so a wrong or expired key shows at once
    """
    from kleinkram.api.client import AuthenticatedClient
    from kleinkram.api_keys import describe_current_key

    console = _console()
    try:
        described = describe_current_key(AuthenticatedClient())
    except AccountDisabled as error:
        console.print(f"[yellow]{error}[/yellow]")
        return
    except NotAuthenticated:
        console.print(
            "[yellow]The server does not accept this key: it is unknown, revoked or expired, "
            "or your account may no longer sign in.[/yellow]"
        )
        return
    except httpx.HTTPError:
        return
    if described is not None:
        console.print(f"  Key [bold]{described.name}[/bold] ({described.display_hint}): {described.summary}")


def logout_on_server(config: Config, name: str) -> None:
    """\
    end the session of a saved login on its server (best effort)

    API keys are not sessions and stay valid; if the server is unreachable or
    older than 0.67, the login is only removed from this machine.
    """
    credentials = config.endpoint_credentials.get(name)
    endpoint = config.endpoints.get(name)
    if credentials is None or endpoint is None or credentials.api_key is not None:
        return
    cookies = {}
    if credentials.refresh_token:
        cookies["refreshtoken"] = credentials.refresh_token
    if credentials.auth_token:
        cookies["authtoken"] = credentials.auth_token
    try:
        httpx.post(
            f"{endpoint.api}/auth/logout",
            cookies=cookies,
            headers={CLI_VERSION_HEADER: __version__},
            timeout=10.0,
        )
    except httpx.HTTPError as e:
        _console().print(f"[yellow]Could not reach {name} to end the session there ({e}).[/yellow]")


def login_flow(
    *,
    url: Optional[str] = None,
    oAuthProvider: Optional[str] = None,
    key: Optional[str] = None,
    headless: bool = False,
    user: Optional[str] = None,
) -> None:
    config = get_config()
    refuse_with_env_override(config, "login")
    _resolve_server(url, config)

    # use cli key login
    if key is not None:
        config.credentials = Credentials(api_key=key)
        save_config(config)
        _console().print(f"[green]✓[/green] Saved API key for [bold]{config.selected_endpoint}[/bold]")
        _print_key_summary()
        return

    # development: log in as a fake-oauth user without a browser
    if user is not None and oAuthProvider == "fake-oauth":
        _direct_oauth_auth(endpoint=config.endpoint.api, provider=oAuthProvider, user=user)
        _print_signed_in(config)
        return

    open_browser = not headless and _has_browser()

    # explicitly chosen provider: the flow through a local callback port
    if oAuthProvider is not None and open_browser:
        _callback_login(api=config.endpoint.api, provider=oAuthProvider, user=user)
        _print_signed_in(config)
        return

    try:
        credentials = _device_auth(api=config.endpoint.api, open_browser=open_browser)
    except DeviceLoginUnsupported:
        # servers older than 0.67: no login codes, use the older flows
        provider = oAuthProvider or LEGACY_DEFAULT_PROVIDER
        _console().print(
            f"[yellow]This server is older than 0.67 and has no login codes; "
            f"logging in with {provider} instead (choose another with --oauth-provider).[/yellow]"
        )
        if open_browser:
            _callback_login(api=config.endpoint.api, provider=provider, user=user)
            _print_signed_in(config)
            return
        credentials = _legacy_headless_auth(url=f"{config.endpoint.api}{OAUTH_SLUG}{provider}?state=cli-no-redirect")

    config.credentials = credentials
    save_config(config)
    _print_signed_in(config)
