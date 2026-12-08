"""\
keep credentials that travel in URLs out of messages and log files

Storage URLs are presigned: their query string is the credential. httpx puts
the full request URL into its exceptions and log lines, so text that may
contain one goes through `redact_urls` before it is printed or logged.
"""

from __future__ import annotations

import logging
import re

REDACTED = "REDACTED"

# query parameters whose value grants access: S3 signatures (v4 and v2),
# CloudFront signed URLs and the tokens of the login callback
_SECRET_PARAMS = (
    r"X-Amz-[A-Za-z-]+",
    r"Signature",
    r"AWSAccessKeyId",
    r"Policy",
    r"Key-Pair-Id",
    r"authtoken",
    r"refreshtoken",
)

_SECRET_PARAM_PATTERN = re.compile(
    r"(?P<prefix>[?&](?:" + "|".join(_SECRET_PARAMS) + r")=)[^&\s'\"<>#)\]]*",
    re.IGNORECASE,
)


def redact_urls(text: str) -> str:
    """replace the values of credential query parameters in `text`; the rest stays readable"""
    return _SECRET_PARAM_PATTERN.sub(lambda m: m.group("prefix") + REDACTED, text)


class RedactingFormatter(logging.Formatter):
    """a log formatter that applies `redact_urls` to the whole record, traceback included"""

    def format(self, record: logging.LogRecord) -> str:
        return redact_urls(super().format(record))
