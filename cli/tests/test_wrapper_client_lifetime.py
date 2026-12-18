from __future__ import annotations

import threading
from concurrent.futures import Future
from datetime import datetime
from datetime import timezone
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest

import kleinkram.api.file_transfer as transfer
import kleinkram.api.routes
import kleinkram.api_keys
import kleinkram.core
import kleinkram.wrappers as wrappers
from kleinkram.api.client import AuthenticatedClient
from kleinkram.api.client import _owned_client
from kleinkram.api.client import _retain_client_for_workers
from kleinkram.config import Config
from kleinkram.config import Credentials
from kleinkram.config import Endpoint
from kleinkram.config import save_config
from kleinkram.models import File
from kleinkram.models import FileState


@pytest.fixture
def tracked_client(monkeypatch):
    transport = httpx.MockTransport(lambda _: httpx.Response(200))
    client = httpx.Client(transport=transport)
    close = Mock(wraps=transport.close)
    monkeypatch.setattr(transport, "close", close)
    constructor = Mock(return_value=client)
    monkeypatch.setattr(wrappers, "AuthenticatedClient", constructor)
    yield client, close, constructor
    client.close()


@pytest.mark.parametrize("resource", ["files", "missions", "projects"])
@pytest.mark.parametrize("owned", [True, False])
@pytest.mark.parametrize("fails", [True, False])
def test_listing_keeps_client_open_until_iteration_finishes(monkeypatch, tracked_client, resource, owned, fails):
    client, close, constructor = tracked_client
    value = object()
    error = RuntimeError("listing failed")

    def listing(active, _query):
        assert active is client
        assert not active.is_closed
        active.get("http://localhost/first")
        yield value
        assert not active.is_closed
        if fails:
            raise error
        active.get("http://localhost/last")

    monkeypatch.setattr(kleinkram.api.routes, f"get_{resource}", listing)
    function = getattr(wrappers, f"list_{resource}")
    kwargs = {} if owned else {"client": client}
    if fails:
        with pytest.raises(RuntimeError) as caught:
            function(**kwargs)
        assert caught.value is error
    else:
        assert function(**kwargs) == [value]
    assert client.is_closed is owned
    assert close.call_count == int(owned)
    assert constructor.call_count == int(owned)


@pytest.mark.parametrize("owned", [True, False])
@pytest.mark.parametrize("operation", ["create_project", "delete_project", "list_api_keys"])
def test_direct_operations_close_only_owned_clients(monkeypatch, tracked_client, owned, operation):
    client, close, constructor = tracked_client
    seen = []

    def perform(active=None, *args, **kwargs):
        active = active if active is not None else kwargs["client"]
        assert active is client
        assert not active.is_closed
        active.get("http://localhost/operation")
        seen.append(active)
        return []

    kwargs = {} if owned else {"client": client}
    if operation == "list_api_keys":
        monkeypatch.setattr(kleinkram.api_keys, operation, perform)
        wrappers.list_api_keys(**kwargs)
    elif operation == "create_project":
        monkeypatch.setattr(kleinkram.core, operation, perform)
        wrappers.create_project(project_name="robot", description="robot recordings", **kwargs)
    else:
        monkeypatch.setattr(kleinkram.core, operation, perform)
        wrappers.delete_project(uuid4(), **kwargs)
    assert seen == [client]
    assert client.is_closed is owned
    assert close.call_count == int(owned)
    assert constructor.call_count == int(owned)


def test_invalid_argument_after_client_creation_still_closes_it(tracked_client):
    client, close, _constructor = tracked_client
    with pytest.raises(ValueError):
        wrappers.get_file("not-a-uuid")
    assert client.is_closed
    close.assert_called_once_with()


@pytest.mark.parametrize("owned", [True, False])
def test_reporting_failure_closes_owned_client_and_remains_nonfatal(monkeypatch, tracked_client, caplog, owned):
    client, close, _constructor = tracked_client

    def report(**kwargs):
        assert kwargs["client"] is client
        assert not client.is_closed
        raise RuntimeError("report failed")

    monkeypatch.setattr(kleinkram.core, "report_diagnostic", report)
    wrappers.warn("robot warning", execution_id=uuid4(), **({} if owned else {"client": client}))
    assert "could not report warning" in caplog.text
    assert client.is_closed is owned
    assert close.call_count == int(owned)


@pytest.mark.parametrize("owned", [True, False])
@pytest.mark.parametrize("operation", ["upload", "download"])
def test_second_interrupt_retains_client_until_transfer_worker_finishes(tmp_path, monkeypatch, owned, operation):
    started = threading.Event()
    release = threading.Event()
    worker_finished = threading.Event()
    api_finished = threading.Event()
    closed = threading.Event()
    requests = []
    file_id = uuid4()

    def respond(request):
        requests.append(request)
        if request.method == "DELETE" or len([r for r in requests if r.method == "GET"]) == 2:
            api_finished.set()
        if request.url.path == transfer.UPLOAD_CREDS:
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "bucket": "recordings",
                            "fileUUID": str(file_id),
                            "accessCredentials": {"accessKey": "a", "secretKey": "b", "sessionToken": "c"},
                        }
                    ]
                },
            )
        return httpx.Response(200, json={"url": "http://localhost/storage"})

    transport = httpx.MockTransport(respond)
    original_close = transport.close

    def close():
        original_close()
        closed.set()

    close_spy = Mock(side_effect=close)
    monkeypatch.setattr(transport, "close", close_spy)
    config_path = tmp_path / "client.json"
    save_config(
        Config(
            endpoints={"local": Endpoint("local", "http://localhost", "http://localhost")},
            endpoint_credentials={"local": Credentials(api_key="test")},
            selected_endpoint="local",
        ),
        config_path,
    )
    client = AuthenticatedClient(config_path=config_path, transport=transport)
    monkeypatch.setattr(wrappers, "AuthenticatedClient", lambda: client)

    def interrupt(_futures):
        assert started.wait(5)
        raise KeyboardInterrupt

    def interrupt_wait(_futures):
        raise KeyboardInterrupt

    monkeypatch.setattr(transfer, "as_completed", interrupt)
    monkeypatch.setattr(transfer, "wait", interrupt_wait)
    if operation == "upload":
        path = tmp_path / "robot.mcap"
        path.write_bytes(b"data")

        def upload_storage(*_args, callback, **_kwargs):
            started.set()
            try:
                assert release.wait(5)
                callback(1)
            finally:
                worker_finished.set()

        monkeypatch.setattr(transfer, "_s3_upload", upload_storage)
        monkeypatch.setattr(transfer, "get_config", lambda: SimpleNamespace(endpoint=SimpleNamespace(s3="http://localhost")))
        monkeypatch.setattr(
            kleinkram.core,
            "upload",
            lambda **kwargs: transfer.upload_files(
                kwargs["client"], {"robot.mcap": kwargs["file_paths"][0]}, uuid4(), n_workers=1
            ),
        )

        def call():
            return wrappers.upload(files=[path], mission_id=uuid4(), **({} if owned else {"client": client}))

    else:
        now = datetime.now(timezone.utc)
        file = File(
            id=file_id,
            name="robot.mcap",
            hash=None,
            size=4,
            type_="MCAP",
            date=now,
            created_at=now,
            updated_at=now,
            mission_id=uuid4(),
            mission_name="mission",
            project_id=uuid4(),
            project_name="robot",
            state=FileState.OK,
        )

        def download_storage(*_args, renew_url, **_kwargs):
            started.set()
            try:
                assert release.wait(5)
                assert renew_url() == "http://localhost/storage"
                raise transfer.TransferCanceledError("canceled")
            finally:
                worker_finished.set()

        monkeypatch.setattr(transfer, "_url_download", download_storage)
        monkeypatch.setattr(
            kleinkram.core,
            "download",
            lambda **kwargs: transfer.download_files(kwargs["client"], {tmp_path / "robot.mcap": file}, concurrency=1),
        )

        def call():
            return wrappers.download(dest=tmp_path, **({} if owned else {"client": client}))

    try:
        with pytest.raises(KeyboardInterrupt):
            call()
        assert not closed.is_set()
        release.set()
        assert worker_finished.wait(5)
        assert api_finished.wait(5)
        if owned:
            assert closed.wait(5)
            close_spy.assert_called_once_with()
        else:
            assert not closed.is_set()
            close_spy.assert_not_called()
        if operation == "upload":
            # A real upload worker cancels its reserved file through the HTTP client.
            assert any(request.method == "DELETE" and request.url.path == transfer.UPLOAD_CANCEL for request in requests)
        else:
            assert len([request for request in requests if request.method == "GET"]) == 2
        if not owned:
            assert client.get("/still-open").status_code == 200
    finally:
        release.set()
        client.close()


def test_owned_client_waits_for_all_workers_when_one_raises(tracked_client):
    client, close, _constructor = tracked_client
    first, last = Future(), Future()
    with _owned_client(client):
        _retain_client_for_workers(client, [first, last])
    first.set_exception(KeyboardInterrupt())
    assert not client.is_closed
    assert client.get("http://localhost/still-working").status_code == 200
    closed = threading.Event()
    original_close = client.close

    def finish_close():
        original_close()
        closed.set()

    client.close = finish_close
    last.set_result(None)
    assert closed.wait(5)
    close.assert_called_once_with()


def test_nested_owned_scopes_restore_outer_client_lifetime(tracked_client):
    outer, close, _constructor = tracked_client
    inner = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200)))
    worker = Future()
    closed = threading.Event()
    original_close = outer.close

    def finish_close():
        original_close()
        closed.set()

    outer.close = finish_close
    with _owned_client(outer):
        with _owned_client(inner):
            _retain_client_for_workers(outer, [worker])
        assert inner.is_closed
        _retain_client_for_workers(outer, [worker])
    assert not outer.is_closed
    assert outer.get("http://localhost/still-working").status_code == 200
    worker.set_result(None)
    assert closed.wait(5)
    close.assert_called_once_with()
