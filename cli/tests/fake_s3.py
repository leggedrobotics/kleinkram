"""A local S3 endpoint that is just enough for boto3's `upload_file`.

It keeps the objects in memory and can fail chosen upload parts once, so a
test sees boto3 send a part again.
"""

from __future__ import annotations

import re
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from dataclasses import field
from http.server import BaseHTTPRequestHandler
from http.server import ThreadingHTTPServer
from typing import Dict
from typing import Iterator
from typing import Set
from urllib.parse import parse_qs
from urllib.parse import urlparse


@dataclass
class FakeS3:
    url: str = ""
    objects: Dict[str, bytes] = field(default_factory=dict)
    # part numbers whose first attempt gets a 500 after the body was read
    fail_parts_once: Set[int] = field(default_factory=set)
    # seconds every upload request waits before it answers
    latency: float = 0.0
    part_attempts: Dict[int, int] = field(default_factory=dict)
    connections: int = 0
    _parts: Dict[str, Dict[int, bytes]] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)


def _read_body(handler: BaseHTTPRequestHandler) -> bytes:
    if handler.headers.get("Transfer-Encoding", "").lower() == "chunked":
        raw = b""
        while True:
            size = int(handler.rfile.readline().split(b";")[0], 16)
            if size == 0:
                while handler.rfile.readline() not in (b"\r\n", b""):
                    pass  # trailers
                break
            raw += handler.rfile.read(size)
            handler.rfile.readline()
    else:
        raw = handler.rfile.read(int(handler.headers.get("Content-Length", 0)))
    if "aws-chunked" in handler.headers.get("Content-Encoding", ""):
        return _decode_aws_chunked(raw)
    return raw


def _decode_aws_chunked(raw: bytes) -> bytes:
    out = b""
    pos = 0
    while True:
        end = raw.index(b"\r\n", pos)
        size = int(raw[pos:end].split(b";")[0], 16)
        pos = end + 2
        if size == 0:
            return out
        end = pos + size
        out += raw[pos:end]
        pos = end + 2


def _handler(s3: FakeS3):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args) -> None:
            pass

        def setup(self) -> None:
            super().setup()
            with s3._lock:
                s3.connections += 1

        def _reply(self, status: int, body: bytes = b"", headers: Dict[str, str] = {}) -> None:
            self.send_response(status)
            for k, v in headers.items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self) -> None:
            url = urlparse(self.path)
            query = parse_qs(url.query, keep_blank_values=True)
            body = _read_body(self)
            key = url.path
            if "uploads" in query:
                upload_id = f"u{len(s3._parts)}"
                with s3._lock:
                    s3._parts[upload_id] = {}
                xml = f"<InitiateMultipartUploadResult><UploadId>{upload_id}</UploadId></InitiateMultipartUploadResult>"
                self._reply(200, xml.encode())
                return
            upload_id = query["uploadId"][0]
            numbers = [int(n) for n in re.findall(rb"<PartNumber>(\d+)</PartNumber>", body)]
            parts = s3._parts.pop(upload_id)
            s3.objects[key] = b"".join(parts[n] for n in sorted(numbers))
            self._reply(200, b'<CompleteMultipartUploadResult><ETag>"x"</ETag></CompleteMultipartUploadResult>')

        def do_PUT(self) -> None:
            url = urlparse(self.path)
            query = parse_qs(url.query)
            body = _read_body(self)
            time.sleep(s3.latency)
            if "partNumber" not in query:
                s3.objects[url.path] = body
                self._reply(200, headers={"ETag": '"x"'})
                return
            number = int(query["partNumber"][0])
            with s3._lock:
                attempt = s3.part_attempts.get(number, 0) + 1
                s3.part_attempts[number] = attempt
            if number in s3.fail_parts_once and attempt == 1:
                self._reply(500, b"<Error><Code>InternalError</Code></Error>")
                return
            with s3._lock:
                s3._parts[query["uploadId"][0]][number] = body
            self._reply(200, headers={"ETag": f'"p{number}"'})

        def do_DELETE(self) -> None:
            self._reply(204)

    return Handler


@contextmanager
def fake_s3() -> Iterator[FakeS3]:
    s3 = FakeS3()
    server = ThreadingHTTPServer(("127.0.0.1", 0), _handler(s3))
    server.daemon_threads = True
    s3.url = f"http://127.0.0.1:{server.server_address[1]}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield s3
    finally:
        server.shutdown()
        server.server_close()
