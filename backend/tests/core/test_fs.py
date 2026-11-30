import os

import pytest

from app.core.config import Settings
from app.core.fs import atomic_write_json, project_dir, read_json


def test_atomic_write_then_read(tmp_path):
    p = tmp_path / "a" / "x.json"
    p.parent.mkdir()
    atomic_write_json(p, {"k": 1})
    assert read_json(p) == {"k": 1}
    assert not p.with_suffix(".json.tmp").exists()


def test_atomic_write_text_writes_utf8_fsyncs_and_replaces(tmp_path, monkeypatch):
    from app.core.fs import atomic_write_text

    fsync_calls: list[int] = []
    replace_calls: list[tuple[str, str]] = []
    real_fsync = os.fsync
    real_replace = os.replace

    def spy_fsync(fd: int) -> None:
        fsync_calls.append(fd)
        real_fsync(fd)

    def spy_replace(src, dst) -> None:
        replace_calls.append((str(src), str(dst)))
        real_replace(src, dst)

    monkeypatch.setattr(os, "fsync", spy_fsync)
    monkeypatch.setattr(os, "replace", spy_replace)

    p = tmp_path / "nested" / "captions.txt"
    atomic_write_text(p, "halo\ndunia 🌍")
    assert p.read_text(encoding="utf-8") == "halo\ndunia 🌍"
    assert not p.with_name(p.name + ".tmp").exists()
    assert len(fsync_calls) == 1
    assert replace_calls == [(str(p.with_name(p.name + ".tmp")), str(p))]


def test_atomic_write_text_preserves_existing_file_on_failure(tmp_path, monkeypatch):
    from app.core.fs import atomic_write_text

    p = tmp_path / "captions.txt"
    p.write_text("versi lama", encoding="utf-8")

    def boom(_src, _dst):
        raise OSError("disk penuh")

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(OSError, match="disk penuh"):
        atomic_write_text(p, "versi baru")
    assert p.read_text(encoding="utf-8") == "versi lama"
    assert not p.with_name(p.name + ".tmp").exists()


def test_read_json_ignores_torn_file(tmp_path):
    p = tmp_path / "x.json"
    p.write_text('{"k": ', encoding="utf-8")
    assert read_json(p) is None


def test_read_json_missing(tmp_path):
    assert read_json(tmp_path / "nope.json") is None


def test_project_dir_created(tmp_path):
    s = Settings(_env_file=None, data_dir=tmp_path)
    d = project_dir(s, "abc")
    assert d == tmp_path / "projects" / "abc" and d.is_dir()
