from __future__ import annotations

import logging

import httpx
import pytest

from kleinkram.errors import AccessDenied
from kleinkram.errors import FileNotFound
from kleinkram.errors import HostNotFound
from kleinkram.errors import KleinkramError
from kleinkram.errors import NotAuthenticated
from kleinkram.errors import NotFound
from kleinkram.errors import UpdateCLIVersion
from kleinkram.errors import extract_request_id
from kleinkram.errors import get_request_id

REQUEST_ID = "4bf92f3577b34da6a3ce929d0e0e4736"


def _response(status_code=500, headers=None, json=None):
    request = httpx.Request("GET", "http://api.test/files?authtoken=secret")
    return httpx.Response(status_code, request=request, headers=headers, json=json)


def test_extract_request_id_reads_header():
    assert extract_request_id(_response(headers={"X-Request-Id": REQUEST_ID})) == REQUEST_ID


def test_extract_request_id_falls_back_to_body():
    assert extract_request_id(_response(json={"requestId": REQUEST_ID})) == REQUEST_ID


@pytest.mark.parametrize("value", ["not-an-id", REQUEST_ID.upper(), REQUEST_ID[1:], ""])
def test_extract_request_id_ignores_malformed_values(value):
    assert extract_request_id(_response(headers={"X-Request-Id": value}, json={"requestId": value})) is None


def test_extract_request_id_without_response_or_json():
    assert extract_request_id(None) is None
    assert extract_request_id(_response()) is None


def test_str_of_error_ends_with_request_id():
    assert str(AccessDenied("cannot update file", request_id=REQUEST_ID)) == (f"cannot update file (Request ID: {REQUEST_ID})")
    assert str(AccessDenied("cannot update file")) == "cannot update file"
    assert AccessDenied("x", request_id=REQUEST_ID).raw_message() == "x"


def test_existing_hierarchies_keep_working():
    exc = HostNotFound(name="'dev'", request_id=REQUEST_ID)
    assert isinstance(exc, NotFound)
    assert isinstance(exc, ValueError)
    assert isinstance(exc, KleinkramError)
    assert isinstance(FileNotFound(name="x"), NotFound)
    assert NotAuthenticated().request_id is None
    assert UpdateCLIVersion(request_id=REQUEST_ID).request_id == REQUEST_ID


def test_get_request_id_of_http_status_error():
    response = _response(headers={"X-Request-Id": REQUEST_ID})
    exc = httpx.HTTPStatusError("boom", request=response.request, response=response)
    assert get_request_id(exc) == REQUEST_ID


def test_get_request_id_follows_cause_chain():
    response = _response(headers={"X-Request-Id": REQUEST_ID})
    cause = httpx.HTTPStatusError("boom", request=response.request, response=response)
    try:
        try:
            raise cause
        except httpx.HTTPStatusError as e:
            raise RuntimeError("wrapped") from e
    except RuntimeError as wrapped:
        assert get_request_id(wrapped) == REQUEST_ID


def test_get_request_id_without_one():
    assert get_request_id(ValueError("x")) is None
    assert get_request_id(AccessDenied("x")) is None


def test_client_logs_every_request_with_request_id(caplog):
    from kleinkram.api.client import AuthenticatedClient

    def handler(request):
        return httpx.Response(200, headers={"X-Request-Id": REQUEST_ID}, request=request)

    client = AuthenticatedClient.__new__(AuthenticatedClient)
    httpx.Client.__init__(client, transport=httpx.MockTransport(handler))
    with caplog.at_level(logging.DEBUG, logger="kleinkram.api.client"):
        client._send_request_with_kleinkram_headers("GET", "http://api.test/files?authtoken=secret")
    messages = [record.getMessage() for record in caplog.records]
    assert any(REQUEST_ID in message and "GET http://api.test/files" in message for message in messages)
    assert not any("secret" in message for message in messages)


def test_client_attaches_request_id_to_update_cli_version():
    from kleinkram.api.client import AuthenticatedClient

    def handler(request):
        return httpx.Response(426, headers={"X-Request-Id": REQUEST_ID}, request=request)

    client = AuthenticatedClient.__new__(AuthenticatedClient)
    httpx.Client.__init__(client, transport=httpx.MockTransport(handler))
    with pytest.raises(UpdateCLIVersion) as raised:
        client._send_request_with_kleinkram_headers("GET", "http://api.test/files")
    assert raised.value.request_id == REQUEST_ID
