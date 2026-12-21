from __future__ import annotations

import re
from argparse import ArgumentParser
from datetime import datetime
from pathlib import Path

VERSION_FILE_PATH = Path() / "cli" / "kleinkram" / "_version.py"
PYPROJECT_PATH = Path() / "cli" / "pyproject.toml"

# the first `version = "..."` line is the one in [project]
PROJECT_VERSION = re.compile(r'^(version\s*=\s*")([^"]+)(")', re.MULTILINE)

VERSION_FILE = """\
from __future__ import annotations

from importlib.metadata import version

__version__ = version("kleinkram")
"""


def write_dev_version() -> None:
    data = PYPROJECT_PATH.read_text(encoding="utf-8")
    if not PROJECT_VERSION.search(data):
        raise SystemExit(f"No version found in {PYPROJECT_PATH}")

    suffix = f"-dev{datetime.now().strftime('%Y%m%d%H%M%S')}"
    data = PROJECT_VERSION.sub(lambda m: m.group(1) + m.group(2) + suffix + m.group(3), data, count=1)
    PYPROJECT_PATH.write_text(data, encoding="utf-8")


def release(dev: bool) -> None:
    if dev:
        write_dev_version()

    with open(VERSION_FILE_PATH, "w") as version_file:
        version_file.write(VERSION_FILE)


def main() -> int:
    arg_parser = ArgumentParser()
    arg_parser.add_argument("--dev", action="store_true")

    args = arg_parser.parse_args()
    release(args.dev)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
