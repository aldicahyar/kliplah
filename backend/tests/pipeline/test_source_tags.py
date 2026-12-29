"""V21: reading the uploader and page link a downloader left in a media file."""
import json
import logging
import subprocess

import pytest

from app.core.config import Settings
from app.pipeline import ingest, source_tags

URL = "https://www.youtube.com/watch?v=abcdefghijk"


def _probe_result(payload: str):
    return lambda cmd, **kwargs: subprocess.CompletedProcess(cmd, 0, stdout=payload)


@pytest.mark.parametrize("failure", [
    FileNotFoundError("ffprobe"),
    subprocess.CalledProcessError(1, "ffprobe"),
    subprocess.TimeoutExpired("ffprobe", 60),
    None,
])
def test_unreadable_tags_do_not_fail(monkeypatch, tmp_path, caplog, failure):
    def run(cmd, **kwargs):
        if failure is not None:
            raise failure
        return subprocess.CompletedProcess(cmd, 0, stdout="{rusak")

    monkeypatch.setattr(source_tags.subprocess, "run", run)
    with caplog.at_level(logging.WARNING, logger=source_tags.__name__):
        assert source_tags.read_file_source(tmp_path / "v.mp4") == (None, None)
    assert len(caplog.records) == 1


@pytest.mark.parametrize("payload", ["[]", "{}", '{"format": null}', '{"format": {"tags": []}}'])
def test_file_without_tags(monkeypatch, tmp_path, payload):
    monkeypatch.setattr(source_tags.subprocess, "run", _probe_result(payload))
    assert source_tags.read_file_source(tmp_path / "v.mp4") == (None, None)


@pytest.mark.parametrize("ranges", [None, [[10, 40]]])
def test_ingest_file_stores_the_source(monkeypatch, tmp_path, ranges):
    video = tmp_path / "upload.mp4"
    video.write_bytes(b"tiny")

    def run(cmd, **kwargs):
        if cmd[0] == "ffprobe":
            assert cmd[-1] == str(video)
            return subprocess.CompletedProcess(
                cmd, 0, stdout=json.dumps({"format": {"tags": {"artist": "Budi", "comment": URL}}}))
        with open(cmd[-1], "wb") as part:
            part.write(b"cut")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(source_tags.subprocess, "run", run)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda d, s: None)
    monkeypatch.setattr(ingest, "probe_duration", lambda p: 120.0 if p == video else 30.0)
    ingest.ingest_file(video, Settings(_env_file=None, data_dir=tmp_path / "data"), project_id="p1", ranges=ranges)
    stored = json.loads((tmp_path / "data" / "projects" / "p1" / "meta.json").read_text(encoding="utf-8"))
    assert (stored["file_source_platform"], stored["file_source_name"]) == ("youtube", "Budi")


@pytest.mark.slow
@pytest.mark.parametrize("name, link_tag", [("v.mp4", "comment"), ("v.mkv", "PURL")])
def test_file_tags_keep_non_latin_letters(tmp_path, name, link_tag):
    video = tmp_path / name
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=64x64:d=1",
        "-metadata", "title=Kisah 日本", "-metadata", "artist=Café 日本", "-metadata", f"{link_tag}={URL}", str(video),
    ], check=True)
    assert source_tags.read_file_source(video) == ("youtube", "Café 日本")
    assert ingest.probe_media_file(video)["title"] == "Kisah 日本"
