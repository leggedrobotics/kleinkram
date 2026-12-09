"""\
download_artifact(extract=True) extracts into a folder named after the archive and
replaces an existing folder only when asked to
"""

from __future__ import annotations

import io
import tarfile
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest

import kleinkram.api.file_transfer
import kleinkram.api.routes
import kleinkram.core


def _write_archive(path: Path, member: str, content: bytes) -> None:
    with tarfile.open(path, "w:gz") as tar:
        info = tarfile.TarInfo(member)
        info.size = len(content)
        tar.addfile(info, io.BytesIO(content))


@pytest.fixture
def fake_execution(monkeypatch):
    execution = SimpleNamespace(
        artifact_state=None,
        artifact_url="http://localhost/artifact",
        artifact_size=1,
        template_name="eval",
    )
    monkeypatch.setattr(kleinkram.api.routes, "get_execution", lambda _client, execution_id: execution)

    def fake_download(*, url, path, size, overwrite):
        _write_archive(Path(path), "result.txt", Path(path).name.encode())

    monkeypatch.setattr(kleinkram.api.file_transfer, "_url_download", fake_download)
    return execution


@pytest.mark.parametrize(
    ("filename", "folder"),
    [
        ("eval.v1.tar.gz", "eval.v1"),
        ("run.2026-12-07.tar.gz", "run.2026-12-07"),
        ("plain.tar.gz", "plain"),
    ],
)
def test_extract_keeps_every_dot_in_the_folder_name(fake_execution, tmp_path, filename, folder):
    path = kleinkram.core.download_artifact(
        client=None, execution_id=uuid4(), output_dir=str(tmp_path), filename=filename, extract=True
    )

    assert Path(path) == tmp_path / folder
    assert (tmp_path / folder / "result.txt").read_bytes() == filename.encode()


def test_extract_keeps_artifacts_with_a_shared_prefix_apart(fake_execution, tmp_path):
    for filename in ("eval.v1.tar.gz", "eval.v2.tar.gz"):
        kleinkram.core.download_artifact(
            client=None, execution_id=uuid4(), output_dir=str(tmp_path), filename=filename, extract=True
        )

    assert (tmp_path / "eval.v1" / "result.txt").read_bytes() == b"eval.v1.tar.gz"
    assert (tmp_path / "eval.v2" / "result.txt").read_bytes() == b"eval.v2.tar.gz"


@pytest.mark.parametrize("filename", [".tar.gz", "..tar.gz", "...tar.gz"])
def test_extract_rejects_a_filename_without_a_folder_name(fake_execution, tmp_path, monkeypatch, filename):
    downloads = []
    monkeypatch.setattr(kleinkram.api.file_transfer, "_url_download", lambda **kwargs: downloads.append(kwargs))

    with pytest.raises(ValueError, match="name before .tar.gz"):
        kleinkram.core.download_artifact(
            client=None, execution_id=uuid4(), output_dir=str(tmp_path), filename=filename, extract=True
        )

    assert downloads == []


def _download(tmp_path, **kwargs):
    return kleinkram.core.download_artifact(
        client=None, execution_id=uuid4(), output_dir=str(tmp_path), filename="eval.tar.gz", extract=True, **kwargs
    )


def test_extract_refuses_an_existing_folder_before_downloading(fake_execution, tmp_path, monkeypatch):
    (tmp_path / "eval").mkdir()
    (tmp_path / "eval" / "mine.txt").write_text("keep")
    downloads = []
    monkeypatch.setattr(kleinkram.api.file_transfer, "_url_download", lambda **kwargs: downloads.append(kwargs))

    with pytest.raises(FileExistsError, match="eval"):
        _download(tmp_path)

    assert downloads == []
    assert [p.name for p in (tmp_path / "eval").iterdir()] == ["mine.txt"]


def test_extract_with_overwrite_replaces_the_existing_folder(fake_execution, tmp_path):
    (tmp_path / "eval").mkdir()
    (tmp_path / "eval" / "stale.txt").write_text("from an earlier execution")

    path = _download(tmp_path, overwrite=True)

    assert Path(path) == tmp_path / "eval"
    assert sorted(p.name for p in (tmp_path / "eval").iterdir()) == ["result.txt"]
    assert sorted(p.name for p in tmp_path.iterdir()) == ["eval", "eval.tar.gz"]


def test_extract_with_overwrite_keeps_the_old_folder_if_the_archive_is_broken(fake_execution, tmp_path, monkeypatch):
    (tmp_path / "eval").mkdir()
    (tmp_path / "eval" / "old.txt").write_text("old")
    monkeypatch.setattr(
        kleinkram.api.file_transfer, "_url_download", lambda *, path, **_kwargs: Path(path).write_bytes(b"not a tar")
    )

    with pytest.raises(ValueError, match="Failed to extract"):
        _download(tmp_path, overwrite=True)

    assert (tmp_path / "eval" / "old.txt").read_text() == "old"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["eval", "eval.tar.gz"]
