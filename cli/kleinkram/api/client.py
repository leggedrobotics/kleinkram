from __future__ import annotations

import base64
import json
import logging
import time
from collections import abc
from concurrent.futures import Future
from contextlib import contextmanager
from contextvars import ContextVar
from http.cookiejar import CookieJar
from http.cookiejar import CookiePolicy
from pathlib import Path
from threading import Lock
from threading import Thread
from typing import Any
from typing import Iterator
from typing import List
from typing import Mapping
from typing import Optional
from typing import Sequence
from typing import Tuple
from typing import Union

import httpx
from httpx._types import PrimitiveData

import kleinkram.errors
from kleinkram._version import __version__
from kleinkram.config import CONFIG_PATH
from kleinkram.config import Config
from kleinkram.config import Credentials
from kleinkram.config import get_config
from kleinkram.config import update_saved_credentials
from kleinkram.errors import NoEndpointConfigured
from kleinkram.errors import NotAuthenticated
from kleinkram.errors import UpdateCLIVersion
from kleinkram.errors import extract_request_id
from kleinkram.errors import get_request_id
from kleinkram.redact import redact_urls

logger = logging.getLogger(__name__)


class _ClientLifetime:
    def __init__(self, client: AuthenticatedClient) -> None:
        self.client = client
        self.workers: List[Future] = []

    def close(self) -> None:
        pending = [worker for worker in self.workers if not worker.done()]
        if not pending:
            self.client.close()
            return

        def close_after_workers() -> None:
            for worker in pending:
                try:
                    worker.result()
                except BaseException:
                    # Wait for every worker, including those that end by raising.
                    pass
            self.client.close()

        Thread(target=close_after_workers, name="kleinkram-api-close", daemon=True).start()


_client_lifetime: ContextVar[Optional[_ClientLifetime]] = ContextVar("kleinkram_client_lifetime", default=None)


@contextmanager
def _owned_client(client: AuthenticatedClient) -> Iterator[AuthenticatedClient]:
    lifetime = _ClientLifetime(client)
    token = _client_lifetime.set(lifetime)
    try:
        yield client
    finally:
        _client_lifetime.reset(token)
        lifetime.close()


def _retain_client_for_workers(client: AuthenticatedClient, workers: abc.Iterable[Future]) -> None:
    lifetime = _client_lifetime.get()
    if lifetime is not None and lifetime.client is client:
        lifetime.workers.extend(worker for worker in workers if not worker.done())


COOKIE_AUTH_TOKEN = "authtoken"
COOKIE_REFRESH_TOKEN = "refreshtoken"
COOKIE_API_KEY = "clikey"

CLI_VERSION_HEADER = "Kleinkram-Client-Version"


Data = Union[PrimitiveData, Any]
NestedData = Mapping[str, Data]
ListData = Sequence[Data]
QueryParams = Mapping[str, Union[Data, NestedData, ListData]]


def _convert_nested_data_query_params_values(key: str, values: NestedData) -> List[Tuple[str, Data]]:
    return [(f"{key}[{k}]", v) for k, v in values.items()]


def _convert_list_data_query_params_values(key: str, values: ListData) -> List[Tuple[str, Data]]:
    return [(key, value) for value in values]


def _convert_query_params_to_httpx_format(
    params: QueryParams,
) -> List[Tuple[str, Data]]:
    ret: List[Tuple[str, Data]] = []
    for key, value in params.items():
        if isinstance(value, (str, int, float, bool)) or value is None:
            ret.append((key, value))
        elif isinstance(value, abc.Mapping):
            ret.extend(_convert_nested_data_query_params_values(key, value))
        elif isinstance(value, abc.Sequence):
            ret.extend(_convert_list_data_query_params_values(key, value))
        else:  # TODO: handle this better
            ret.append((key, str(value)))
    return ret


def _access_token_expired(token: str, leeway: float = 30.0) -> bool:
    """\
    whether a JWT access token is (about to be) expired, read from its `exp`
    claim without checking the signature (the server does that)
    """
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        exp = json.loads(base64.urlsafe_b64decode(payload)).get("exp")
    except (IndexError, ValueError):
        return True
    if not isinstance(exp, (int, float)):
        return False
    return exp <= time.time() + leeway


class _StoreNoCookies(CookiePolicy):
    """\
    keeps cookies the server sets out of the client's cookie jar

    The client is shared by the threads of a transfer, so whatever lands in the
    jar would go out with every request. Credentials are attached to each
    request instead, the refresh token only to the refresh itself.
    """

    netscape = True
    rfc2965 = False
    hide_cookie2 = False

    def set_ok(self, cookie: Any, request: Any) -> bool:
        return False

    def return_ok(self, cookie: Any, request: Any) -> bool:
        return False

    def domain_return_ok(self, domain: str, request: Any) -> bool:
        return False

    def path_return_ok(self, path: str, request: Any) -> bool:
        return False


# shared by every client in this process: all of them use the same saved login
_REFRESH_LOCK = Lock()


class AuthenticatedClient(httpx.Client):
    _config: Config
    _api_key: Optional[str]
    _access_token: Optional[str]

    def __init__(self, config_path: Path = CONFIG_PATH, *args: Any, **kwargs: Any) -> None:
        kwargs.setdefault("timeout", 60.0)
        super().__init__(*args, **kwargs)
        self.cookies = CookieJar(policy=_StoreNoCookies())

        self._config = get_config(path=config_path)
        self._config_path = config_path
        self._api_key = None
        self._access_token = None

        if not self._config.has_endpoint:
            raise NoEndpointConfigured()
        if self._config.credentials is None:
            logger.info("not authenticated...")
            raise NotAuthenticated
        elif (api_key := self._config.credentials.api_key) is not None:
            logger.info("using cli key...")
            self._api_key = api_key
        else:
            logger.info("using refresh token...")
            assert self._config.credentials.auth_token is not None, "unreachable"
            self._access_token = self._config.credentials.auth_token

    def _auth_cookie(self) -> Tuple[Optional[str], str]:
        """the access token (`None` for an api key) and the cookie header that sends it"""
        if self._api_key is not None:
            return None, f"{COOKIE_API_KEY}={self._api_key}"
        token = self._access_token
        return token, f"{COOKIE_AUTH_TOKEN}={token}"

    def _refresh_token(self, failed_access_token: Optional[str]) -> None:
        """\
        replace `failed_access_token`, which the server refused

        Threads that get a 401 at the same time wait for one refresh and then
        use its result: the server rotates the refresh token, so it is
        presented only once.
        """
        if self._config.credentials is None:
            raise NotAuthenticated

        if self._api_key is not None:
            raise RuntimeError("cannot refresh token when using cli key auth")

        name = self._config.selected_endpoint
        assert name is not None, "unreachable"

        with _REFRESH_LOCK:
            if self._access_token != failed_access_token:
                logger.info("using tokens another thread refreshed...")
                return

            in_memory = self._config.credentials

            def refresh(on_disk: Optional[Credentials]) -> Credentials:
                current = on_disk or in_memory
                # another client or `klein` process refreshed in the meantime:
                # use its tokens instead of presenting an already rotated one
                if (
                    current.auth_token is not None
                    and current.auth_token != failed_access_token
                    and not _access_token_expired(current.auth_token)
                ):
                    logger.info("using tokens refreshed by another process...")
                    return current
                if current.refresh_token is None:
                    raise NotAuthenticated

                logger.info("refreshing token...")
                response = self._send_request_with_kleinkram_headers(
                    "POST",
                    f"{self._config.endpoint.api}/auth/refresh-token",
                    headers={"Cookie": f"{COOKIE_REFRESH_TOKEN}={current.refresh_token}"},
                )
                if response.status_code == 401:
                    raise NotAuthenticated(request_id=extract_request_id(response))
                response.raise_for_status()
                # the server rotates the refresh token: the old one stops working
                # shortly, so the new one must be saved
                return Credentials(
                    auth_token=response.cookies[COOKIE_AUTH_TOKEN],
                    refresh_token=response.cookies.get(COOKIE_REFRESH_TOKEN) or current.refresh_token,
                )

            new = update_saved_credentials(name, refresh, self._config_path)

            assert new is not None and new.auth_token is not None, "unreachable"
            self._access_token = new.auth_token

    def _send_request_with_kleinkram_headers(self, *args: Any, **kwargs: Any) -> httpx.Response:
        # add the cli version to the headers
        headers = dict(kwargs.get("headers") or {})
        headers.setdefault(CLI_VERSION_HEADER, __version__)
        kwargs["headers"] = headers

        # send the request
        response = super().request(*args, **kwargs)
        request_id = extract_request_id(response)
        logger.debug(
            "%s %s -> %s (request ID: %s)",
            response.request.method,
            redact_urls(str(response.request.url)),
            response.status_code,
            request_id or "-",
        )

        # check version compatibility
        if response.status_code == 426:
            raise UpdateCLIVersion(request_id=request_id)
        return response

    def _send_authenticated(self, *args: Any, **kwargs: Any) -> Tuple[httpx.Response, Optional[str]]:
        """send with the current credentials; returns the response and the access token it carried"""
        token, cookie = self._auth_cookie()
        headers = dict(kwargs.get("headers") or {})
        headers["Cookie"] = cookie
        kwargs["headers"] = headers
        return self._send_request_with_kleinkram_headers(*args, **kwargs), token

    # Narrower than httpx's `params`: this client takes nested mappings that
    # httpx's QueryParamTypes cannot express, and converts them itself.
    def request(  # type: ignore[override]
        self,
        method: str,
        url: str | httpx.URL,
        *,
        params: QueryParams | None = None,
        **kwargs: Any,
    ) -> httpx.Response:
        if isinstance(url, httpx.URL):
            raise NotImplementedError(f"`httpx.URL` is not supported {url!r}")
        if not url.startswith("/"):
            url = f"/{url}"

        # try to do a request
        full_url = f"{self._config.endpoint.api}{url}"
        logger.info(f"requesting {method} {full_url}")

        httpx_params = _convert_query_params_to_httpx_format(params or {})
        response, sent_token = self._send_authenticated(method, full_url, params=httpx_params, **kwargs)

        logger.info(f"got response {response}")

        # if the requesting a refresh token fails, we are not logged in
        if (url == "/auth/refresh-token") and response.status_code == 401:
            logger.info("got 401, not logged in...")
            raise NotAuthenticated(request_id=extract_request_id(response))

        # otherwise we try to refresh the token
        if response.status_code == 401:
            logger.info("got 401, trying to refresh token...")
            try:
                self._refresh_token(sent_token)
            except Exception as e:
                raise NotAuthenticated(request_id=get_request_id(e) or extract_request_id(response))

            logger.info(f"retrying request {method} {full_url}")
            response, _ = self._send_authenticated(method, full_url, params=httpx_params, **kwargs)
            logger.info(f"got response {response}")
            return response
        else:
            return response

    def delete(  # type: ignore[override]
        self,
        url: str | httpx.URL,
        *,
        params: QueryParams | None = None,
        **kwargs: Any,
    ) -> httpx.Response:
        return self.request("DELETE", url, params=params, **kwargs)
