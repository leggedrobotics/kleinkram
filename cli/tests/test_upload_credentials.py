from __future__ import annotations

from pathlib import Path
from typing import Any
from typing import Dict
from typing import List
from unittest.mock import MagicMock
from unittest.mock import patch
from uuid import uuid4

import boto3
import httpx
from botocore.awsrequest import AWSResponse

from kleinkram.api import file_transfer


def credentials_response(credentials: dict) -> httpx.Response:
    data = {"bucket": "bucket", "fileUUID": str(uuid4()), "accessCredentials": credentials}
    return httpx.Response(201, json={"data": [data]}, request=httpx.Request("POST", "http://api/files/temporaryAccess"))


def request_credentials(credentials: dict) -> file_transfer.UploadCredentials:
    client = MagicMock()
    client.post.return_value = credentials_response(credentials)
    return file_transfer._get_upload_creditials(client, internal_filename="a.mcap", mission_id=uuid4(), file_size=1)


def test_credentials_carry_the_region_of_the_server() -> None:
    creds = request_credentials({"accessKey": "k", "secretKey": "s", "sessionToken": "t", "region": "eu-central-1"})

    assert creds.region == "eu-central-1"


def test_if_the_server_sends_no_region_credentials_use_us_east_1() -> None:
    creds = request_credentials({"accessKey": "k", "secretKey": "s", "sessionToken": "t"})

    assert creds.region == "us-east-1"


def test_upload_signs_for_the_region_of_the_credentials(tmp_path: Path) -> None:
    path = tmp_path / "a.mcap"
    path.write_bytes(b"x")
    creds = file_transfer.UploadCredentials("k", "s", "t", uuid4(), "bucket", "eu-central-1")

    with patch("kleinkram.api.file_transfer.boto3.client") as client:
        file_transfer._s3_upload(path, endpoint="https://s3.example", credentials=creds)

    assert client.call_args.kwargs["region_name"] == "eu-central-1"


def test_credentials_carry_the_key_to_upload_to_and_whether_they_only_create() -> None:
    client = MagicMock()
    data = {
        "bucket": "bucket",
        "fileUUID": str(uuid4()),
        "objectKey": "version-key",
        "accessCredentials": {"accessKey": "k", "secretKey": "s", "sessionToken": "t", "createOnly": True},
    }
    client.post.return_value = httpx.Response(
        201, json={"data": [data]}, request=httpx.Request("POST", "http://api/files/temporaryAccess")
    )

    creds = file_transfer._get_upload_creditials(client, internal_filename="a.mcap", mission_id=uuid4(), file_size=1)

    assert creds.key == "version-key"
    assert creds.create_only is True


def test_if_the_server_sends_no_key_upload_to_the_upload_id() -> None:
    creds = request_credentials({"accessKey": "k", "secretKey": "s", "sessionToken": "t"})

    assert creds.key == str(creds.file_id)
    assert creds.create_only is False


def _sent_headers(tmp_path: Path, create_only: bool) -> List[Dict[str, str]]:
    """The headers of the requests an upload sends, without a network."""
    path = tmp_path / "a.mcap"
    path.write_bytes(b"x")
    creds = file_transfer.UploadCredentials(
        "k", "s", "t", uuid4(), "bucket", "us-east-1", object_key="version-key", create_only=create_only
    )
    sent: List[Dict[str, str]] = []

    def answer(request: Any, **_: Any) -> AWSResponse:
        sent.append({key: value.decode() if isinstance(value, bytes) else value for key, value in request.headers.items()})
        raw = MagicMock()
        raw.stream.return_value = [b""]
        return AWSResponse(request.url, 200, {"ETag": '"etag"'}, raw)

    real_client = boto3.client

    def client_with_stub(*args: Any, **kwargs: Any) -> Any:
        client = real_client(*args, **kwargs)
        client.meta.events.register("before-send.s3", answer)
        return client

    with patch("kleinkram.api.file_transfer.boto3.client", side_effect=client_with_stub):
        file_transfer._s3_upload(path, endpoint="https://s3.example", credentials=creds)
    return sent


def test_if_the_credentials_only_create_the_upload_sends_if_none_match_and_signs_it(tmp_path: Path) -> None:
    (headers,) = _sent_headers(tmp_path, create_only=True)

    assert headers["If-None-Match"] == "*"
    assert "if-none-match" in headers["Authorization"]


def test_if_the_credentials_may_overwrite_the_upload_sends_no_if_none_match(tmp_path: Path) -> None:
    (headers,) = _sent_headers(tmp_path, create_only=False)

    assert "If-None-Match" not in headers
