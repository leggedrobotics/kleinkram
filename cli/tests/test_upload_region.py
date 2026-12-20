from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock
from unittest.mock import patch
from uuid import uuid4

import httpx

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
