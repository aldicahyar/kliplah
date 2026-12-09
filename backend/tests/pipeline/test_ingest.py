import json
from pathlib import Path

import pytest

from app.core.config import Settings
from app.pipeline import ingest
from app.pipeline.ingest import (
    IngestError,
    ensure_disk_space,
    ingest_youtube,
    meta_from_info,
    parse_youtube_id,
    probe_youtube,
    ytdl_base_opts,
)

FIXTURES = Path(__file__).parents[1] / "fixtures"


@pytest.fixture
def info():
    return json.loads((FIXTURES / "ytdlp_info.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("url,vid", [
    ("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", "dQw4w9WgXcQ"),
    ("https://youtu.be/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
    ("https://youtu.be/dQw4w9WgXcQ?si=abc", "dQw4w9WgXcQ"),
    ("https://m.youtube.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ"),
    ("https://www.youtube.com/live/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
    ("https://youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
])
def test_parse_youtube_id(url, vid):
    assert parse_youtube_id(url) == vid


@pytest.mark.parametrize("url", ["https://vimeo.com/1", "bukan url", "https://www.youtube.com/watch?v=short"])
def test_parse_youtube_id_rejects(url):
    with pytest.raises(IngestError) as e:
        parse_youtube_id(url)
    assert e.value.code == "INVALID_URL" and e.value.retryable is False


def test_meta_from_info_with_heatmap(info):
    m = meta_from_info(info)
    assert m.project_id == info["id"] and m.video_id == info["id"]
    assert m.source_type == "youtube" and m.duration == 3612.0
    assert len(m.heatmap) == 3 and m.heatmap[0].value == 1.0


def test_meta_from_info_without_heatmap(info):
    info.pop("heatmap")
    assert meta_from_info(info).heatmap == []
    info["heatmap"] = None
    assert meta_from_info(info).heatmap == []


def test_ensure_disk_space_raises(monkeypatch, tmp_path):
    monkeypatch.setattr(ingest.shutil, "disk_usage", lambda p: (0, 0, 1 * 1024**3))
    with pytest.raises(IngestError) as e:
        ensure_disk_space(tmp_path, 100)
    assert e.value.code == "DISK_FULL"


def test_ensure_disk_space_ok(monkeypatch, tmp_path):
    monkeypatch.setattr(ingest.shutil, "disk_usage", lambda p: (0, 0, 10 * 1024**3))
    ensure_disk_space(tmp_path, 1024**3)


class _FakeYDL:
    error: str | None = None

    def __init__(self, opts):
        self.opts = opts

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def extract_info(self, url, download=False):
        raise ingest.DownloadError(self.error)


@pytest.mark.parametrize("msg,code,retryable", [
    ("ERROR: [youtube] x: Private video. Sign in if you've been granted access", "VIDEO_UNAVAILABLE", False),
    ("ERROR: [youtube] x: Video unavailable", "VIDEO_UNAVAILABLE", False),
    ("ERROR: Sign in to confirm your age", "AGE_RESTRICTED", False),
    ("ERROR: [youtube] x: Sign in to confirm you're not a bot", "DOWNLOAD_BLOCKED", False),
    ("ERROR: Unable to download webpage: timed out", "NETWORK", True),
])
def test_ingest_youtube_maps_errors(monkeypatch, tmp_path, msg, code, retryable):
    _FakeYDL.error = msg
    monkeypatch.setattr(ingest, "YoutubeDL", _FakeYDL)
    s = Settings(_env_file=None, data_dir=tmp_path)
    with pytest.raises(IngestError) as e:
        ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s)
    assert e.value.code == code and e.value.retryable is retryable


def test_ingest_youtube_skips_when_checkpoint_exists(monkeypatch, tmp_path, info):
    s = Settings(_env_file=None, data_dir=tmp_path)
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    d.mkdir(parents=True)
    (d / "source.mp4").write_bytes(b"x")
    info["id"] = "dQw4w9WgXcQ"
    (d / "meta.json").write_text(json.dumps(meta_from_info(info).model_dump()), encoding="utf-8")
    monkeypatch.setattr(ingest, "YoutubeDL", None)  # would crash if used
    src, meta = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s)
    assert src == d / "source.mp4" and meta.project_id == "dQw4w9WgXcQ"


class _DownloadingYDL:
    """Fake yt-dlp that 'downloads' by writing the output file named by outtmpl."""
    info: dict = {}

    def __init__(self, opts):
        self.opts = opts

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def extract_info(self, url, download=False):
        return self.info

    def download(self, urls):
        Path(self.opts["outtmpl"].replace("%(ext)s", "mp4")).write_bytes(b"v")


def test_ingest_youtube_project_id_overrides_folder(monkeypatch, tmp_path, info):
    info["id"] = "dQw4w9WgXcQ"
    _DownloadingYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _DownloadingYDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    s = Settings(_env_file=None, data_dir=tmp_path)
    src, meta = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, project_id="proj-abc")
    d = tmp_path / "projects" / "proj-abc"
    assert src == d / "source.mp4" and src.exists()
    assert meta.project_id == "proj-abc" and meta.video_id == "dQw4w9WgXcQ"
    assert json.loads((d / "meta.json").read_text(encoding="utf-8"))["project_id"] == "proj-abc"
    assert not (tmp_path / "projects" / "dQw4w9WgXcQ").exists()


def test_ingest_file_project_id_overrides_folder(monkeypatch, tmp_path):
    video = tmp_path / "upload.mp4"
    video.write_bytes(b"tiny")
    monkeypatch.setattr(ingest, "probe_duration", lambda p: 12.5)
    s = Settings(_env_file=None, data_dir=tmp_path / "data")
    src, meta = ingest.ingest_file(video, s, project_id="proj-xyz")
    d = tmp_path / "data" / "projects" / "proj-xyz"
    assert src == d / "source.mp4" and src.read_bytes() == b"tiny"
    assert meta.project_id == "proj-xyz" and meta.source_type == "upload" and meta.duration == 12.5
    assert json.loads((d / "meta.json").read_text(encoding="utf-8"))["project_id"] == "proj-xyz"


class _RangeYDL(_DownloadingYDL):
    """Records every YoutubeDL instance so tests can inspect options per download."""
    instances: list = []
    downloads: list = []

    def __init__(self, opts):
        super().__init__(opts)
        _RangeYDL.instances.append(self)

    def download(self, urls):
        _RangeYDL.downloads.append(self.opts)
        super().download(urls)


@pytest.fixture
def range_ydl(monkeypatch, info):
    info["id"] = "dQw4w9WgXcQ"
    _RangeYDL.info, _RangeYDL.instances, _RangeYDL.downloads = info, [], []
    monkeypatch.setattr(ingest, "YoutubeDL", _RangeYDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    return _RangeYDL


def test_ingest_with_ranges_downloads_each_range_with_keyframe_cuts(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path)
    src, meta = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[1800, 1900], [60, 120.5]])
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    assert len(range_ydl.downloads) == 2
    for opts in range_ydl.downloads:
        assert opts["force_keyframes_at_cuts"] is True and callable(opts["download_ranges"])
    assert [o["outtmpl"] for o in range_ydl.downloads] == [str(d / "source_r0.%(ext)s"), str(d / "source_r1.%(ext)s")]
    sections = [list(o["download_ranges"]({}, None)) for o in range_ydl.downloads]
    assert sections[0][0]["start_time"] == 60 and sections[0][0]["end_time"] == 120.5
    assert sections[1][0]["start_time"] == 1800 and sections[1][0]["end_time"] == 1900
    assert (d / "source_r0.mp4").exists() and (d / "source_r1.mp4").exists() and not (d / "source.mp4").exists()
    assert src == d / "source_r0.mp4"
    assert meta.ranges == [{"index": 0, "start": 60.0, "end": 120.5, "file": "source_r0.mp4"},
                           {"index": 1, "start": 1800.0, "end": 1900.0, "file": "source_r1.mp4"}]
    assert json.loads((d / "meta.json").read_text(encoding="utf-8"))["ranges"] == meta.ranges


def test_ingest_ranges_resume_skips_existing_files(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path)
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    d.mkdir(parents=True)
    (d / "source_r0.mp4").write_bytes(b"done")
    _, meta = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[60, 120], [1800, 1900]])
    assert [o["outtmpl"] for o in range_ydl.downloads] == [str(d / "source_r1.%(ext)s")]
    assert (d / "source_r0.mp4").read_bytes() == b"done"
    assert [r["file"] for r in meta.ranges] == ["source_r0.mp4", "source_r1.mp4"]


def test_ingest_ranges_missing_file_after_download_is_retryable(monkeypatch, tmp_path, range_ydl):
    monkeypatch.setattr(range_ydl, "download", lambda self, urls: None)
    s = Settings(_env_file=None, data_dir=tmp_path)
    with pytest.raises(IngestError) as e:
        ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[60, 120]])
    assert e.value.code == "NETWORK" and e.value.retryable is True


def test_ingest_ranges_disk_check_uses_total_range_length(monkeypatch, tmp_path, range_ydl):
    seen = []
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: seen.append(n))
    s = Settings(_env_file=None, data_dir=tmp_path)
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[60, 120], [1800, 1900]])
    assert seen == [int(160 * 1.5 * 1024**2)]


def test_ingest_without_ranges_keeps_s1_behaviour(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path)
    src, meta = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s)
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    assert src == d / "source.mp4" and src.exists()
    assert meta.ranges == []
    assert len(range_ydl.downloads) == 1
    assert "download_ranges" not in range_ydl.downloads[0]
    assert range_ydl.downloads[0]["outtmpl"] == str(d / "source.%(ext)s")


def test_cookies_browser_passed_to_ytdlp(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path)
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[60, 120]], cookies_browser="edge")
    assert range_ydl.instances and all(i.opts["cookiesfrombrowser"] == ("edge",) for i in range_ydl.instances)


def test_ytdl_base_opts_without_cookies(tmp_path):
    opts = ytdl_base_opts(Settings(_env_file=None, data_dir=tmp_path))
    assert opts["quiet"] is True and opts["noprogress"] is True and opts["noplaylist"] is True
    assert "cookiesfrombrowser" not in opts


@pytest.mark.parametrize("msg", [
    "ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.",
    "ERROR: [youtube] x: This video is age-restricted",
])
def test_age_restricted_error_mentions_cookies(monkeypatch, tmp_path, msg):
    _FakeYDL.error = msg
    monkeypatch.setattr(ingest, "YoutubeDL", _FakeYDL)
    with pytest.raises(IngestError) as e:
        ingest_youtube("https://youtu.be/dQw4w9WgXcQ", Settings(_env_file=None, data_dir=tmp_path))
    assert e.value.code == "AGE_RESTRICTED" and e.value.retryable is False
    assert str(e.value) == "Video ini dibatasi umur. Isi pengaturan cookies_browser (mis. chrome) lalu coba lagi."


@pytest.mark.parametrize("msg", [
    "ERROR: Could not copy Chrome cookie database. See https://github.com/yt-dlp/yt-dlp/issues/7271",
    "sqlite3.OperationalError: database is locked",
])
def test_locked_cookie_db_message(monkeypatch, tmp_path, msg):
    _FakeYDL.error = msg
    monkeypatch.setattr(ingest, "YoutubeDL", _FakeYDL)
    with pytest.raises(IngestError) as e:
        ingest_youtube("https://youtu.be/dQw4w9WgXcQ", Settings(_env_file=None, data_dir=tmp_path))
    assert e.value.code == "DOWNLOAD_BLOCKED" and e.value.retryable is False
    assert str(e.value) == ("Cookie browser terkunci. Tutup browser itu atau pilih browser lain "
                            "di pengaturan cookies_browser.")


def test_probe_reports_subtitles_chat_chapters(monkeypatch, tmp_path, info):
    info["subtitles"] = {"live_chat": [{"ext": "json"}], "id": [{"ext": "vtt"}], "en": [{"ext": "vtt"}]}
    info["automatic_captions"] = {"id": [{"ext": "vtt"}], "de": [{"ext": "vtt"}]}
    info["chapters"] = [{"start_time": 0.0, "end_time": 600.0, "title": "Pembuka"},
                        {"start_time": 600.0, "end_time": 3612.0, "title": "Inti"}]
    calls = []

    class _ProbeYDL(_DownloadingYDL):
        def extract_info(self, url, download=False):
            calls.append((self.opts, download))
            return info

        def download(self, urls):
            raise AssertionError("probe must not download")

    monkeypatch.setattr(ingest, "YoutubeDL", _ProbeYDL)
    meta = probe_youtube("https://youtu.be/dQw4w9WgXcQ", Settings(_env_file=None, data_dir=tmp_path),
                         cookies_browser="firefox")
    assert calls and calls[0][1] is False and calls[0][0]["cookiesfrombrowser"] == ("firefox",)
    assert meta.duration == 3612.0 and len(meta.heatmap) == 3
    assert meta.subtitles == {"manual": ["en", "id"], "auto": ["de", "id"]}
    assert meta.has_live_chat is True
    assert meta.chapters == [{"start": 0.0, "end": 600.0, "title": "Pembuka"},
                             {"start": 600.0, "end": 3612.0, "title": "Inti"}]
    assert meta.ranges == []


def test_probe_without_subtitle_fields(monkeypatch, tmp_path, info):
    _DownloadingYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _DownloadingYDL)
    meta = probe_youtube("https://youtu.be/dQw4w9WgXcQ", Settings(_env_file=None, data_dir=tmp_path))
    assert meta.subtitles == {"manual": [], "auto": []} and meta.has_live_chat is False and meta.chapters == []


def test_ingest_file_supports_ranges(monkeypatch, tmp_path):
    video = tmp_path / "upload.mp4"
    video.write_bytes(b"tiny")
    calls = []

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        if cmd[0] == "ffprobe":
            class Out:
                stdout = json.dumps({"format": {"duration": "120.0"}})
            return Out()
        out_path = Path(cmd[-1])
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(b"cut")
        return None

    monkeypatch.setattr(ingest.subprocess, "run", fake_run)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda d, s: None)
    monkeypatch.setattr(ingest, "probe_duration", lambda p: 120.0 if p == video else 30.0)
    src, meta = ingest.ingest_file(video, Settings(_env_file=None, data_dir=tmp_path / "data"), ranges=[[10, 40]])
    assert src.name == "source_r0.mp4"
    assert src.exists()
    assert len(meta.ranges) == 1
    assert meta.ranges[0]["file"] == "source_r0.mp4"
    assert any("ffmpeg" in c[0] for c in calls)


def test_heatmap_peak_ranges_merges_pads_and_limits():
    pts = [
        ingest.HeatPoint(start=10, end=20, value=0.4),
        ingest.HeatPoint(start=30, end=35, value=0.8),
        ingest.HeatPoint(start=42, end=48, value=0.9),  # gap 7s <= 15s -> merges with 30..35
        ingest.HeatPoint(start=100, end=105, value=0.95),  # short 5s -> padded +/-10s -> 92.5..112.5 or 90..115
        ingest.HeatPoint(start=200, end=220, value=0.7),
        ingest.HeatPoint(start=300, end=320, value=0.72),
        ingest.HeatPoint(start=400, end=420, value=0.75),
        ingest.HeatPoint(start=500, end=520, value=0.68),  # 6th peak, dropped (max 5)
    ]
    peaks = ingest.heatmap_peak_ranges(pts, duration=600.0)
    assert len(peaks) == 5
    # Chronological order
    assert [p["start"] for p in peaks] == sorted(p["start"] for p in peaks)
    # 500..520 (0.68) was weakest of 6 so dropped; 30..48 merged to 30..48 with peak 0.9
    assert peaks[0] == {"start": 30.0, "end": 48.0, "peak": 0.9}
    assert peaks[1]["end"] - peaks[1]["start"] >= 15.0
    assert ingest.heatmap_peak_ranges([ingest.HeatPoint(start=0, end=10, value=0.3)], 100.0) == []


def test_probe_media_file_parses_ffprobe(monkeypatch, tmp_path):
    video = tmp_path / "Podcast Episode 1.mp4"
    video.write_bytes(b"v")

    class Out:
        stdout = json.dumps(
            {
                "format": {"duration": "321.5", "tags": {"title": "Judul Tertanam"}},
                "streams": [
                    {"codec_type": "video", "width": 1920, "height": 1080},
                    {"codec_type": "audio", "codec_name": "aac"},
                ],
                "chapters": [
                    {"start_time": "0.0", "end_time": "120.0", "tags": {"title": "Pembuka"}},
                ],
            }
        )

    monkeypatch.setattr(ingest.subprocess, "run", lambda *a, **kw: Out())
    info = ingest.probe_media_file(video, fallback_title="Podcast Episode 1")
    assert info == {
        "title": "Judul Tertanam",
        "duration": 321.5,
        "width": 1920,
        "height": 1080,
        "has_audio": True,
        "chapters": [{"start": 0.0, "end": 120.0, "title": "Pembuka"}],
    }


def test_cached_meta_with_zero_duration_uses_none(tmp_path, info):
    s = Settings(_env_file=None, data_dir=tmp_path)
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    d.mkdir(parents=True)
    (d / "source_r0.mp4").write_bytes(b"v")
    info["id"] = "dQw4w9WgXcQ"
    info["duration"] = 0.0
    meta = meta_from_info(info).model_copy(
        update={"ranges": [{"index": 0, "start": 60.0, "end": 120.0, "file": "source_r0.mp4"}]}
    )
    (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")
    got = ingest._cached_meta(d / "meta.json", d, [[60, 120]])
    assert got == meta


def test_video_unavailable_message_does_not_mention_age(monkeypatch, tmp_path):
    _FakeYDL.error = "ERROR: [youtube] x: Video unavailable"
    monkeypatch.setattr(ingest, "YoutubeDL", _FakeYDL)
    with pytest.raises(IngestError) as e:
        ingest_youtube("https://youtu.be/dQw4w9WgXcQ", Settings(_env_file=None, data_dir=tmp_path))
    assert e.value.code == "VIDEO_UNAVAILABLE"
    assert "umur" not in str(e.value).lower()


def test_ingest_ranges_does_not_reuse_stale_files_when_ranges_differ(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path)
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    _, meta1 = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[60, 120]])
    assert meta1.ranges[0]["start"] == 60.0
    (d / "source_r0.mp4").write_bytes(b"stale")
    range_ydl.downloads.clear()

    _, meta2 = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[1800, 1900]])
    assert len(range_ydl.downloads) == 1
    assert meta2.ranges[0]["start"] == 1800.0
    assert (d / "source_r0.mp4").read_bytes() == b"v"


def test_probe_filters_auto_captions_to_orig_languages(monkeypatch, tmp_path, info):
    from app.core.errors import AppError
    from app.pipeline.youtube_subs import SubtitlePlan, resolve_subtitle_plan

    info["automatic_captions"] = {
        "en-orig": [{"ext": "json3"}],
        "en": [{"ext": "json3"}],
        "id": [{"ext": "json3"}],
    }
    _DownloadingYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _DownloadingYDL)
    meta = probe_youtube("https://youtu.be/dQw4w9WgXcQ", Settings(_env_file=None, data_dir=tmp_path))
    assert meta.subtitles["auto"] == ["en"]
    assert resolve_subtitle_plan("youtube_auto", meta, "id") == SubtitlePlan("youtube_auto", "en", True)
    empty = meta.model_copy(update={"subtitles": {"manual": [], "auto": []}})
    with pytest.raises(AppError) as e:
        resolve_subtitle_plan("youtube_auto", empty, "id")
    assert e.value.code == "VALIDATION"


def test_range_download_uses_fast_encode_args(tmp_path, range_ydl, monkeypatch):
    import os

    monkeypatch.setattr(os, "cpu_count", lambda: 8)
    s = Settings(_env_file=None, data_dir=tmp_path)
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[60, 120]], encode_threads=4)
    opts = range_ydl.downloads[0]
    assert opts["force_keyframes_at_cuts"] is True
    assert opts["external_downloader_args"] == {
        "ffmpeg_o": [
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
            "-threads", "4", "-c:a", "aac", "-b:a", "128k",
        ]
    }

    # Default encode_threads = max(1, cpu_count - 2) = 6 when not supplied
    range_ydl.downloads.clear()
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, project_id="p-default", ranges=[[60, 120]])
    ff_args = range_ydl.downloads[0]["external_downloader_args"]["ffmpeg_o"]
    assert "-preset" in ff_args and ff_args[ff_args.index("-preset") + 1] == "ultrafast"
    assert "-threads" in ff_args and ff_args[ff_args.index("-threads") + 1] == "6"


def test_full_download_has_no_encode_args(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path, max_video_height=1080)
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s)
    opts = range_ydl.downloads[0]
    assert "external_downloader_args" not in opts
    assert "download_ranges" not in opts
    assert "force_keyframes_at_cuts" not in opts
    assert "height<=1080" in opts["format"]


def test_range_format_respects_range_max_height(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path, max_video_height=1080)
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, project_id="p-720", ranges=[[60, 120]])
    assert "height<=720" in range_ydl.downloads[0]["format"]

    range_ydl.downloads.clear()
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, project_id="p-480", ranges=[[60, 120]], range_max_height=480)
    assert "height<=480" in range_ydl.downloads[0]["format"]
    assert s.max_video_height == 1080


def test_range_end_adjusted_to_real_file_duration(tmp_path, range_ydl, monkeypatch, caplog):
    import logging
    import subprocess
    from app.domain.ranges import SourceMap

    monkeypatch.setattr(
        ingest.subprocess, "run",
        lambda *a, **kw: subprocess.CompletedProcess(a[0], 0, stdout=json.dumps({"format": {"duration": "1750.0"}})),
    )
    s = Settings(_env_file=None, data_dir=tmp_path)
    with caplog.at_level(logging.WARNING):
        _, meta = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[1800, 3600]])
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    assert meta.ranges == [{"index": 0, "start": 1800.0, "end": 3550.0, "file": "source_r0.mp4"}]
    assert json.loads((d / "meta.json").read_text(encoding="utf-8"))["ranges"] == meta.ranges
    assert any("source_r0.mp4" in rec.message for rec in caplog.records)

    smap = SourceMap.from_meta(meta, d)
    assert smap.locate(3549.0) is not None and smap.locate(3580.0) is None

    # Cache hit on the same requested range preserves adjusted end without re-downloading
    range_ydl.downloads.clear()
    _, cached_meta = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[1800, 3600]])
    assert range_ydl.downloads == [] and cached_meta.ranges == meta.ranges

    # Small drift (<= 2 s) leaves requested end untouched without warning
    caplog.clear()
    monkeypatch.setattr(
        ingest.subprocess, "run",
        lambda *a, **kw: subprocess.CompletedProcess(a[0], 0, stdout=json.dumps({"format": {"duration": "1798.5"}})),
    )
    _, meta_ok = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, project_id="p-tol", ranges=[[1800, 3600]])
    assert meta_ok.ranges[0]["end"] == 3600.0
    assert caplog.records == []

    # ffprobe error logs warning and does not fail
    caplog.clear()

    def boom(*a, **kw):
        raise subprocess.CalledProcessError(1, "ffprobe")

    monkeypatch.setattr(ingest.subprocess, "run", boom)
    _, meta_err = ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, project_id="p-err", ranges=[[1800, 3600]])
    assert meta_err.ranges[0]["end"] == 3600.0
    assert any("ffprobe" in rec.message.lower() for rec in caplog.records)


def test_meta_from_info_reads_language_hint(info):
    info["language"] = "ko"
    assert meta_from_info(info).language == "ko"

    info["language"] = "pt-BR"
    assert meta_from_info(info).language == "pt"

    info.pop("language", None)
    assert meta_from_info(info).language is None

    info["language"] = "zz"
    assert meta_from_info(info).language is None


def test_ingest_youtube_emits_early_meta_before_download_and_sets_project_id(monkeypatch, tmp_path, info):
    info["id"] = "dQw4w9WgXcQ"
    info["title"] = "Judul Awal"
    info["channel"] = "Kanal Awal"
    info["duration"] = 3612
    seen: list[tuple[str, object]] = []

    class _EarlyMetaYDL(_DownloadingYDL):
        def download(self, urls):
            seen.append(("download", len(seen)))
            super().download(urls)

    _EarlyMetaYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _EarlyMetaYDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    s = Settings(_env_file=None, data_dir=tmp_path)

    src, meta = ingest_youtube(
        "https://youtu.be/dQw4w9WgXcQ",
        s,
        project_id="proj-early",
        on_meta=lambda m: seen.append(("meta", m)),
    )
    assert src.exists()
    assert seen[0][0] == "meta" and seen[1][0] == "download"
    early = seen[0][1]
    assert early.project_id == "proj-early"
    assert early.title == "Judul Awal"
    assert early.channel == "Kanal Awal"
    assert early.duration == 3612.0
    assert early.video_id == "dQw4w9WgXcQ"
    assert meta.project_id == "proj-early"


def test_ingest_youtube_full_two_stream_progress_and_merge_hooks(monkeypatch, tmp_path, info):
    info["id"] = "dQw4w9WgXcQ"
    info["requested_formats"] = [
        {"format_id": "137", "filesize": 1000},
        {"format_id": "140", "filesize": 200},
    ]
    seen_opts: list[dict] = []

    class _HookYDL(_DownloadingYDL):
        def download(self, urls):
            seen_opts.append(self.opts)
            ph = self.opts["progress_hooks"][0]
            pp = self.opts["postprocessor_hooks"][0]
            ph({"status": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed": 100.0,
                "info_dict": {"format_id": "137"}})
            # Jitter/regression must be clamped monotonically
            ph({"status": "downloading", "downloaded_bytes": 200, "total_bytes": 1000, "speed": 100.0,
                "info_dict": {"format_id": "137"}})
            ph({"status": "finished", "downloaded_bytes": 1000, "info_dict": {"format_id": "137"}})
            ph({"status": "downloading", "downloaded_bytes": 100, "total_bytes_estimate": 200, "speed": 100.0,
                "info_dict": {"format_id": "140"}})
            ph({"status": "finished", "downloaded_bytes": 200, "info_dict": {"format_id": "140"}})
            pp({"status": "started"})
            pp({"status": "finished"})
            super().download(urls)

    _HookYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _HookYDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    s = Settings(_env_file=None, data_dir=tmp_path)
    events: list[tuple[float, dict | None]] = []

    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, on_progress=lambda f, d: events.append((f, d)))

    assert "progress_hooks" in seen_opts[0] and "postprocessor_hooks" in seen_opts[0]
    assert events == [
        (0.3958, {"phase": "downloading", "downloaded_bytes": 500, "total_bytes": 1200, "speed_bps": 100.0, "eta_sec": 7}),
        (0.3958, {"phase": "downloading", "downloaded_bytes": 500, "total_bytes": 1200, "speed_bps": 100.0, "eta_sec": 7}),
        (0.7917, {"phase": "downloading", "downloaded_bytes": 1000, "total_bytes": 1200, "speed_bps": 100.0, "eta_sec": 0}),
        (0.8708, {"phase": "downloading", "downloaded_bytes": 1100, "total_bytes": 1200, "speed_bps": 100.0, "eta_sec": 1}),
        (0.95, {"phase": "downloading", "downloaded_bytes": 1200, "total_bytes": 1200, "speed_bps": 100.0, "eta_sec": 0}),
        (0.95, {"phase": "merging"}),
        (0.99, {"phase": "merging"}),
    ]
    assert ytdl_base_opts(s)["noprogress"] is True


def test_ingest_youtube_full_single_stream_progress_and_missing_totals(monkeypatch, tmp_path, info):
    info["id"] = "dQw4w9WgXcQ"
    info.pop("requested_formats", None)
    info.pop("filesize", None)
    info.pop("filesize_approx", None)

    class _SingleHookYDL(_DownloadingYDL):
        def download(self, urls):
            ph = self.opts["progress_hooks"][0]
            pp = self.opts["postprocessor_hooks"][0]
            ph({"status": "downloading", "downloaded_bytes": 256, "total_bytes": None, "eta": None,
                "filename": "source.mp4"})
            ph({"status": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed": 125.0,
                "filename": "source.mp4"})
            ph({"status": "finished", "downloaded_bytes": 1000, "filename": "source.mp4"})
            pp({"status": "processing"})
            pp({"status": "finished"})
            super().download(urls)

    _SingleHookYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _SingleHookYDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    s = Settings(_env_file=None, data_dir=tmp_path)
    events: list[tuple[float, dict | None]] = []

    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, on_progress=lambda f, d: events.append((f, d)))

    assert events == [
        (0.0, {"phase": "downloading", "downloaded_bytes": 256, "total_bytes": None, "speed_bps": None, "eta_sec": None}),
        (0.475, {"phase": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed_bps": 125.0, "eta_sec": 4}),
        (0.95, {"phase": "downloading", "downloaded_bytes": 1000, "total_bytes": 1000, "speed_bps": 125.0, "eta_sec": 0}),
        (0.95, {"phase": "merging"}),
        (0.99, {"phase": "merging"}),
    ]


def test_ingest_youtube_range_progress_with_hooks_and_resume_cache(monkeypatch, tmp_path, info):
    info["id"] = "dQw4w9WgXcQ"
    d = tmp_path / "projects" / "dQw4w9WgXcQ"
    d.mkdir(parents=True)
    # First range already exists on disk (resumed)
    (d / "source_r0.mp4").write_bytes(b"cached")
    seen_range_opts: list[dict] = []

    class _RangeHookYDL(_DownloadingYDL):
        def download(self, urls):
            seen_range_opts.append(self.opts)
            ph = self.opts["progress_hooks"][0]
            pp = self.opts["postprocessor_hooks"][0]
            ph({"status": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed": 125.0})
            ph({"status": "finished", "downloaded_bytes": 1000})
            pp({"status": "finished"})
            super().download(urls)

    _RangeHookYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _RangeHookYDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    s = Settings(_env_file=None, data_dir=tmp_path)
    events: list[tuple[float, dict | None]] = []

    ingest_youtube(
        "https://youtu.be/dQw4w9WgXcQ",
        s,
        ranges=[[60, 120], [1800, 1900]],
        on_progress=lambda f, d: events.append((f, d)),
    )

    assert len(seen_range_opts) == 1
    assert "progress_hooks" in seen_range_opts[0] and "postprocessor_hooks" in seen_range_opts[0]
    assert events[0] == (0.5, {"phase": "range", "part": 1, "total_parts": 2})
    assert events[1] == (0.5, {"phase": "range", "part": 2, "total_parts": 2})
    assert events[2][1]["phase"] == "range" and events[2][1]["part"] == 2 and events[2][1]["total_parts"] == 2
    assert events[2][1]["downloaded_bytes"] == 500 and events[2][1]["total_bytes"] == 1000
    assert events[2][1]["speed_bps"] == 125.0 and events[2][1]["eta_sec"] == 4
    assert 0.5 < events[2][0] < 0.99
    assert events[-1] == (0.99, {"phase": "range", "part": 2, "total_parts": 2})
    # Monotonic and capped <= 0.99
    fracs = [f for f, _ in events]
    assert fracs == sorted(fracs) and all(f <= 0.99 for f in fracs)


def test_ingest_youtube_audio_first_then_large_video_does_not_freeze_at_85(monkeypatch, tmp_path, info):
    """P-13 reproduction: small ~30MB audio first, then ~690MB video must rise smoothly 0 -> 0.95."""
    audio_size = 30 * 1024 * 1024
    video_size = 690 * 1024 * 1024
    total_size = audio_size + video_size
    info["id"] = "dQw4w9WgXcQ"
    # requested_formats lists video (137) first, audio (140) second — yt-dlp downloads audio first
    info["requested_formats"] = [
        {"format_id": "137", "filesize": video_size},
        {"format_id": "140", "filesize": audio_size},
    ]

    class _P13YDL(_DownloadingYDL):
        def download(self, urls):
            ph = self.opts["progress_hooks"][0]
            pp = self.opts["postprocessor_hooks"][0]
            ph({"status": "downloading", "downloaded_bytes": 15 * 1024 * 1024, "total_bytes": audio_size,
                "speed": 5_000_000.0, "info_dict": {"format_id": "140"}})
            ph({"status": "finished", "downloaded_bytes": audio_size, "total_bytes": audio_size,
                "info_dict": {"format_id": "140"}})
            ph({"status": "downloading", "downloaded_bytes": 345 * 1024 * 1024, "total_bytes_estimate": 699 * 1024 * 1024,
                "speed": 10_000_000.0, "info_dict": {"format_id": "137"}})
            ph({"status": "downloading", "downloaded_bytes": 673 * 1024 * 1024, "total_bytes_estimate": 692 * 1024 * 1024,
                "speed": 10_000_000.0, "info_dict": {"format_id": "137"}})
            ph({"status": "finished", "downloaded_bytes": video_size, "total_bytes": video_size,
                "info_dict": {"format_id": "137"}})
            pp({"status": "finished"})
            super().download(urls)

    _P13YDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _P13YDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    s = Settings(_env_file=None, data_dir=tmp_path)
    events: list[tuple[float, dict | None]] = []

    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, on_progress=lambda f, d: events.append((f, d)))

    dl_events = [(f, d) for f, d in events if d and d.get("phase") == "downloading"]
    # Audio finished (30 / 720 MB * 0.95 ~= 0.0396), NOT 0.85!
    assert dl_events[1][0] < 0.1
    # Video at 345 MB must have aggregate downloaded_bytes = 375 MB and locked total = 720 MB
    assert dl_events[2][1]["downloaded_bytes"] == audio_size + 345 * 1024 * 1024
    assert dl_events[2][1]["total_bytes"] == total_size
    assert dl_events[3][1]["total_bytes"] == total_size
    assert dl_events[2][0] < dl_events[3][0] < 0.95
    assert dl_events[4][0] == 0.95


def test_ingest_youtube_video_first_then_audio_matches_aggregate_total(monkeypatch, tmp_path, info):
    """Stream order (video first vs audio first) must produce the same locked total and 0.95 ceiling."""
    audio_size = 30 * 1024 * 1024
    video_size = 690 * 1024 * 1024
    total_size = audio_size + video_size
    info["id"] = "dQw4w9WgXcQ"
    info["requested_formats"] = [
        {"format_id": "137", "filesize_approx": video_size},
        {"format_id": "140", "filesize_approx": audio_size},
    ]

    class _VideoFirstYDL(_DownloadingYDL):
        def download(self, urls):
            ph = self.opts["progress_hooks"][0]
            ph({"status": "downloading", "downloaded_bytes": 345 * 1024 * 1024, "total_bytes": video_size,
                "speed": 10_000_000.0, "info_dict": {"format_id": "137"}})
            ph({"status": "finished", "downloaded_bytes": video_size, "info_dict": {"format_id": "137"}})
            ph({"status": "downloading", "downloaded_bytes": 15 * 1024 * 1024, "total_bytes": audio_size,
                "speed": 5_000_000.0, "info_dict": {"format_id": "140"}})
            ph({"status": "finished", "downloaded_bytes": audio_size, "info_dict": {"format_id": "140"}})
            super().download(urls)

    _VideoFirstYDL.info = info
    monkeypatch.setattr(ingest, "YoutubeDL", _VideoFirstYDL)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda p, n: None)
    s = Settings(_env_file=None, data_dir=tmp_path)
    events: list[tuple[float, dict | None]] = []

    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, on_progress=lambda f, d: events.append((f, d)))

    dl_events = [(f, d) for f, d in events if d and d.get("phase") == "downloading"]
    assert all(d["total_bytes"] == total_size for _, d in dl_events)
    assert dl_events[1][0] == round((video_size / total_size) * 0.95, 4)
    assert dl_events[3][0] == 0.95
    assert dl_events[3][1]["downloaded_bytes"] == total_size


def test_download_tracker_unknown_total_keeps_zero_frac_and_emits_bytes():
    events: list[tuple[float, dict | None]] = []
    tracker = ingest._DownloadProgressTracker(lambda f, d: events.append((f, d)))
    tracker.configure_full({"requested_formats": [{"format_id": "137"}, {"format_id": "140"}]})

    tracker.progress_hook({"status": "downloading", "downloaded_bytes": 5_000_000, "info_dict": {"format_id": "140"}})
    tracker.progress_hook({"status": "downloading", "downloaded_bytes": 12_000_000, "info_dict": {"format_id": "140"}})

    assert [f for f, _ in events] == [0.0, 0.0]
    assert events[0][1]["total_bytes"] is None and events[0][1]["downloaded_bytes"] == 5_000_000
    assert events[1][1]["total_bytes"] is None and events[1][1]["downloaded_bytes"] == 12_000_000
    assert events[1][1]["eta_sec"] is None


def test_download_tracker_locks_fluctuating_estimate_and_computes_5s_moving_speed_eta():
    now = [0.0]
    events: list[tuple[float, dict | None]] = []
    tracker = ingest._DownloadProgressTracker(
        lambda f, d: events.append((f, d)),
        clock=lambda: now[0],
        speed_window_sec=5.0,
    )
    tracker.configure_full({"filesize_approx": 1000})

    # t=0s: speed 100 B/s
    tracker.progress_hook({"status": "downloading", "downloaded_bytes": 100, "total_bytes_estimate": 1200, "speed": 100.0})
    # t=3s: speed 200 B/s -> 5s avg = 150 B/s, remaining = 700 -> ETA = round(700/150) = 5
    now[0] = 3.0
    tracker.progress_hook({"status": "downloading", "downloaded_bytes": 300, "total_bytes_estimate": 900, "speed": 200.0})
    # t=6s: t=0s sample expires; window has [200, 400] -> avg = 300 B/s, remaining = 400 -> ETA = round(400/300) = 1
    now[0] = 6.0
    tracker.progress_hook({"status": "downloading", "downloaded_bytes": 600, "total_bytes_estimate": 850, "speed": 400.0})

    assert all(d["total_bytes"] == 1000 for _, d in events)
    assert [f for f, _ in events] == sorted(f for f, _ in events)
    assert events[0][1]["speed_bps"] == 100.0 and events[0][1]["eta_sec"] == 9
    assert events[1][1]["speed_bps"] == 150.0 and events[1][1]["eta_sec"] == 5
    assert events[2][1]["speed_bps"] == 300.0 and events[2][1]["eta_sec"] == 1


def test_download_tracker_range_multi_part_uses_moving_speed_and_aggregate_eta():
    now = [0.0]
    events: list[tuple[float, dict | None]] = []
    tracker = ingest._DownloadProgressTracker(
        lambda f, d: events.append((f, d)),
        clock=lambda: now[0],
        speed_window_sec=5.0,
    )
    ph1, pp1 = tracker.range_hooks(0, 2)
    ph2, pp2 = tracker.range_hooks(1, 2)

    ph1({"status": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed": 100.0})
    ph1({"status": "finished", "downloaded_bytes": 1000})
    pp1({"status": "finished"})

    now[0] = 2.0
    ph2({"status": "downloading", "downloaded_bytes": 250, "total_bytes": 1000, "speed": 300.0})
    ph2({"status": "finished", "downloaded_bytes": 1000})
    pp2({"status": "finished"})

    # Part 2 downloading uses moving average of (100, 300) = 200.0, remaining 750 -> eta 4s
    p2_dl = next(d for _, d in events if d and d.get("part") == 2 and d.get("downloaded_bytes") == 250)
    assert p2_dl["speed_bps"] == 200.0
    assert p2_dl["eta_sec"] == 4
    assert p2_dl["total_bytes"] == 1000
    fracs = [f for f, _ in events]
    assert fracs == sorted(fracs) and events[-1][0] == 0.99


def test_probe_media_file_rejects_audio_only_and_zero_duration_images(monkeypatch, tmp_path):
    """C-03: non-video (e.g. MP3) and duration <= 0 (e.g. PNG) must raise IngestError VALIDATION."""
    f = tmp_path / "sample.bin"
    f.write_bytes(b"data")

    for payload in (
        {"format": {"duration": "120.0"}, "streams": [{"codec_type": "audio"}]},
        {"format": {"duration": "0.0"}, "streams": [{"codec_type": "video", "codec_name": "png", "width": 100, "height": 100}]},
    ):
        class Out:
            stdout = json.dumps(payload)

        monkeypatch.setattr(ingest.subprocess, "run", lambda *a, **kw: Out())
        with pytest.raises(IngestError) as exc:
            ingest.probe_media_file(f)
        assert exc.value.code == "VALIDATION"


def test_ingest_file_writes_part_and_cleans_up_on_ffmpeg_failure(monkeypatch, tmp_path):
    """C-02: ingest_file cuts to .part, cleans up on CalledProcessError, and maps error code."""
    video = tmp_path / "upload.mp4"
    video.write_bytes(b"tiny")
    data_dir = tmp_path / "data"
    seen_out_args: list[str] = []

    def fail_run(cmd, **kwargs):
        out_arg = Path(cmd[-1])
        seen_out_args.append(out_arg.name)
        out_arg.parent.mkdir(parents=True, exist_ok=True)
        out_arg.write_bytes(b"partial-junk")
        raise ingest.subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(ingest.subprocess, "run", fail_run)
    monkeypatch.setattr(ingest, "ensure_disk_space", lambda d, s: None)
    monkeypatch.setattr(ingest, "probe_duration", lambda p: 120.0)

    with pytest.raises(IngestError) as exc:
        ingest.ingest_file(video, Settings(_env_file=None, data_dir=data_dir), project_id="p-c02", ranges=[[10, 40]])

    assert exc.value.code == "FFMPEG_ERROR"
    assert seen_out_args == ["source_r0.mp4.part"]
    pdir = data_dir / "projects" / "p-c02"
    assert not (pdir / "source_r0.mp4").exists()
    assert not (pdir / "source_r0.mp4.part").exists()


def test_estimate_stream_bytes_prefers_exact_then_approx_then_tbr():
    assert ingest.estimate_stream_bytes({"filesize": 100, "filesize_approx": 200}, 10) == 100
    assert ingest.estimate_stream_bytes({"filesize_approx": 200}, 10) == 200
    assert ingest.estimate_stream_bytes({"tbr": 800}, 10) == 1_000_000
    assert ingest.estimate_stream_bytes({}, 10) is None


def test_estimate_download_bytes_sums_video_and_audio():
    info = {
        "duration": 10,
        "requested_formats": [{"format_id": "v", "tbr": 800}, {"format_id": "a", "filesize": 50}],
    }
    assert ingest.estimate_download_bytes(info) == 1_000_050


def test_aggregator_uses_estimate_from_first_hook_and_never_jumps():
    info = {
        "duration": 10,
        "requested_formats": [{"format_id": "v", "tbr": 800}, {"format_id": "a", "filesize": 50}],
    }
    agg = ingest._StreamAggregator.from_info(info)
    frac, dl, total = agg.update(
        {
            "status": "downloading",
            "info_dict": {"format_id": "v"},
            "downloaded_bytes": 500_025,
            "total_bytes_estimate": 9_999_999,
        }
    )
    assert dl == 500_025
    assert total == 1_000_050
    assert abs(frac - 0.95 * 500_025 / 1_000_050) < 1e-6


def test_probe_youtube_uses_download_selector_and_reports_size(monkeypatch):
    seen_opts: list[dict] = []
    fake_info = {
        "id": "dQw4w9WgXcQ",
        "title": "Demo",
        "duration": 10.0,
        "requested_formats": [{"format_id": "v", "tbr": 800}, {"format_id": "a", "filesize": 50}],
    }

    class _FakeProbeYDL:
        def __init__(self, opts):
            seen_opts.append(opts)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def extract_info(self, url, download=False):
            return fake_info

    monkeypatch.setattr(ingest, "YoutubeDL", _FakeProbeYDL)
    s = Settings(_env_file=None)
    meta = ingest.probe_youtube("https://youtu.be/dQw4w9WgXcQ", s)
    expected = ingest.ytdl_format_opts(s.max_video_height)
    assert seen_opts[0]["format"] == expected["format"]
    assert seen_opts[0]["format_sort"] == expected["format_sort"]
    assert meta.estimated_bytes == 1_000_050



def test_heatmap_peak_ranges_merges_ranges_that_overlap_after_padding():
    # Minor: two short peaks 18 s apart stay separate before padding (gap > 15 s), but +/-10 s padding makes them
    # overlap; the suggestions must not overlap, so they are merged again after padding.
    pts = [
        ingest.HeatPoint(start=100, end=105, value=0.9),
        ingest.HeatPoint(start=123, end=128, value=0.8),
    ]
    peaks = ingest.heatmap_peak_ranges(pts, duration=600.0)
    assert peaks == [{"start": 90.0, "end": 138.0, "peak": 0.9}]


def test_probe_media_file_reports_missing_ffprobe_as_server_error(monkeypatch, tmp_path):
    video = tmp_path / "v.mp4"
    video.write_bytes(b"v")

    def missing(*a, **kw):
        raise FileNotFoundError("ffprobe")

    monkeypatch.setattr(ingest.subprocess, "run", missing)
    with pytest.raises(ingest.IngestError) as e:
        ingest.probe_media_file(video)
    assert e.value.code == "FFMPEG_MISSING"
    assert "ffprobe" in str(e.value)


def test_probe_media_file_has_a_timeout(monkeypatch, tmp_path):
    video = tmp_path / "v.mp4"
    video.write_bytes(b"v")
    seen = {}

    def slow(cmd, **kw):
        seen.update(kw)
        raise ingest.subprocess.TimeoutExpired(cmd, kw.get("timeout"))

    monkeypatch.setattr(ingest.subprocess, "run", slow)
    with pytest.raises(ingest.IngestError) as e:
        ingest.probe_media_file(video)
    assert seen.get("timeout") and seen["timeout"] <= 120
    assert e.value.code == "VALIDATION"
    assert "terlalu lama" in str(e.value)


def test_resolution_options_from_info_filters_to_available_up_to_2160p():
    info = {
        "duration": 100.0,
        "formats": [
            {"format_id": "a1", "vcodec": "none", "acodec": "mp4a", "filesize": 5_000_000, "abr": 128},
            {"format_id": "v480", "vcodec": "avc1", "acodec": "none", "height": 480, "filesize": 10_000_000},
            {"format_id": "v720", "vcodec": "avc1", "acodec": "none", "height": 720, "filesize": 20_000_000},
            {"format_id": "v1080", "vcodec": "avc1", "acodec": "none", "height": 1080, "filesize": 40_000_000},
            {"format_id": "v4k", "vcodec": "vp9", "acodec": "none", "height": 2160, "filesize": 120_000_000},
            {"format_id": "v8k", "vcodec": "av01", "acodec": "none", "height": 4320, "filesize": 400_000_000},
        ],
    }
    opts = ingest.resolution_options_from_info(info)
    assert opts == [
        {"height": 720, "label": "720p", "estimated_bytes": 25_000_000},
        {"height": 1080, "label": "1080p", "estimated_bytes": 45_000_000},
        {"height": 2160, "label": "2160p", "estimated_bytes": 125_000_000},
    ]


def _vfmt(w, h, size):
    return {"vcodec": "avc1", "acodec": "none", "width": w, "height": h, "filesize": size, "ext": "mp4"}


def test_resolution_options_cover_widescreen_formats_by_height_cap():
    """1920x800 is '1080p' even though its height is not 1080; the option value stays the yt-dlp height cap."""
    info = {
        "duration": 100.0,
        "formats": [
            {"vcodec": "none", "acodec": "mp4a", "filesize": 5_000_000, "abr": 128},
            _vfmt(1280, 534, 10_000_000),
            _vfmt(1920, 800, 20_000_000),
            _vfmt(3840, 1600, 80_000_000),
        ],
    }
    assert ingest.resolution_options_from_info(info) == [
        {"height": 720, "label": "720p", "estimated_bytes": 15_000_000},
        {"height": 1080, "label": "1080p", "estimated_bytes": 25_000_000},
        {"height": 2160, "label": "2160p", "estimated_bytes": 85_000_000},
    ]


def test_resolution_options_cover_vertical_formats_with_truthful_labels():
    """A vertical video's tall formats map to larger height caps; labels follow the picked format's class."""
    info = {
        "duration": 100.0,
        "formats": [
            {"vcodec": "none", "acodec": "mp4a", "filesize": 5_000_000, "abr": 128},
            _vfmt(608, 1080, 8_000_000),
            _vfmt(720, 1280, 12_000_000),
            _vfmt(1080, 1920, 30_000_000),
        ],
    }
    assert ingest.resolution_options_from_info(info) == [
        {"height": 1080, "label": "608p", "estimated_bytes": 13_000_000},
        {"height": 1440, "label": "720p", "estimated_bytes": 17_000_000},
        {"height": 2160, "label": "1080p", "estimated_bytes": 35_000_000},
    ]


def _full_fmt(fid, *, w=1920, h=1080, vcodec="avc1.640028", acodec="none", ext="mp4",
              tbr=2000, filesize=None, dynamic_range="SDR", abr=None):
    d = {
        "format_id": fid,
        "url": f"https://example.invalid/{fid}",
        "ext": ext,
        "vcodec": vcodec,
        "acodec": acodec,
        "width": w,
        "height": h,
        "tbr": tbr,
        "filesize": filesize,
        "dynamic_range": dynamic_range,
    }
    if abr is not None:
        d["abr"] = abr
    return d


def test_select_prefers_vp9_1440_over_mp4_1080():
    info = {
        "id": "v1",
        "title": "t",
        "duration": 100.0,
        "formats": [
            _full_fmt("v1080", w=1920, h=1080, vcodec="avc1.640028", ext="mp4", filesize=20_000_000),
            _full_fmt("v1440", w=2560, h=1440, vcodec="vp9", ext="webm", filesize=50_000_000),
            _full_fmt("a140", w=None, h=None, vcodec="none", acodec="mp4a.40.2", ext="m4a", tbr=128, abr=128, filesize=2_000_000),
        ],
    }
    v, a = ingest.select_video_format(info, 1440)
    assert v is not None and v["height"] == 1440 and v["vcodec"].startswith("vp9")
    assert a is not None and a["format_id"] == "a140"


def test_select_prefers_h264_then_vp9_then_av1_same_height():
    formats_all = [
        _full_fmt("v_av1", vcodec="av01.0.08M.08", ext="mp4", tbr=3000, filesize=30_000_000),
        _full_fmt("v_vp9", vcodec="vp9", ext="webm", tbr=2500, filesize=25_000_000),
        _full_fmt("v_h264", vcodec="avc1.640028", ext="mp4", tbr=2000, filesize=20_000_000),
        _full_fmt("a140", w=None, h=None, vcodec="none", acodec="mp4a.40.2", ext="m4a", tbr=128, abr=128, filesize=2_000_000),
    ]
    v1, _ = ingest.select_video_format({"id": "v1", "title": "t", "duration": 100.0, "formats": formats_all}, 1080)
    assert v1 is not None and v1["format_id"] == "v_h264"

    formats_no_h264 = [f for f in formats_all if f["format_id"] != "v_h264"]
    v2, _ = ingest.select_video_format({"id": "v1", "title": "t", "duration": 100.0, "formats": formats_no_h264}, 1080)
    assert v2 is not None and v2["format_id"] == "v_vp9"


def test_select_skips_hdr():
    info = {
        "id": "v1",
        "title": "t",
        "duration": 100.0,
        "formats": [
            _full_fmt("v1440_sdr", w=2560, h=1440, vcodec="vp9", ext="webm", dynamic_range="SDR", filesize=40_000_000),
            _full_fmt("v2160_hdr", w=3840, h=2160, vcodec="vp9.2", ext="webm", dynamic_range="HDR10", filesize=90_000_000),
            _full_fmt("a140", w=None, h=None, vcodec="none", acodec="mp4a.40.2", ext="m4a", tbr=128, abr=128, filesize=2_000_000),
        ],
    }
    v, _ = ingest.select_video_format(info, 2160)
    assert v is not None and v["format_id"] == "v1440_sdr" and v["height"] == 1440


def test_select_prefers_m4a_audio():
    info = {
        "id": "v1",
        "title": "t",
        "duration": 100.0,
        "formats": [
            _full_fmt("v1080", filesize=20_000_000),
            _full_fmt("a_opus", w=None, h=None, vcodec="none", acodec="opus", ext="webm", tbr=160, abr=160, filesize=3_000_000),
            _full_fmt("a_m4a", w=None, h=None, vcodec="none", acodec="mp4a.40.2", ext="m4a", tbr=128, abr=128, filesize=2_000_000),
        ],
    }
    _, a = ingest.select_video_format(info, 1080)
    assert a is not None and a["ext"] == "m4a"


def test_options_match_selection():
    info = {
        "id": "v1",
        "title": "t",
        "duration": 100.0,
        "formats": [
            _full_fmt("v720", w=1280, h=720, vcodec="avc1.4d401f", ext="mp4", filesize=10_000_000),
            _full_fmt("v1080_av1", w=1920, h=1080, vcodec="av01.0.08M.08", ext="mp4", filesize=35_000_000),
            _full_fmt("v1080_vp9", w=1920, h=1080, vcodec="vp9", ext="webm", filesize=25_000_000),
            _full_fmt("v1440_vp9", w=2560, h=1440, vcodec="vp9", ext="webm", filesize=50_000_000),
            _full_fmt("a_opus", w=None, h=None, vcodec="none", acodec="opus", ext="webm", tbr=160, abr=160, filesize=3_000_000),
            _full_fmt("a_m4a", w=None, h=None, vcodec="none", acodec="mp4a.40.2", ext="m4a", tbr=128, abr=128, filesize=2_000_000),
        ],
    }
    opts = ingest.resolution_options_from_info(info)
    assert [o["height"] for o in opts] == [720, 1080, 1440]
    for item in opts:
        v, a = ingest.select_video_format(info, item["height"])
        assert v is not None
        expected_size = ingest.estimate_stream_bytes(v, 100.0) + (ingest.estimate_stream_bytes(a, 100.0) if a else 0)
        assert item["estimated_bytes"] == expected_size
        assert item["label"] == f"{ingest.resolution_class(v.get('width'), int(v['height']))}p"


def test_options_skip_hdr_only_tier():
    info = {
        "id": "v1",
        "title": "t",
        "duration": 100.0,
        "formats": [
            _full_fmt("v1440_sdr", w=2560, h=1440, vcodec="vp9", ext="webm", dynamic_range="SDR", filesize=40_000_000),
            _full_fmt("v2160_hdr", w=3840, h=2160, vcodec="vp9.2", ext="webm", dynamic_range="HDR10", filesize=90_000_000),
            _full_fmt("a140", w=None, h=None, vcodec="none", acodec="mp4a.40.2", ext="m4a", tbr=128, abr=128, filesize=2_000_000),
        ],
    }
    opts = ingest.resolution_options_from_info(info)
    assert [o["height"] for o in opts] == [1440]


def test_options_vertical_label():
    info = {
        "id": "v1",
        "title": "t",
        "duration": 100.0,
        "formats": [
            _full_fmt("v_vert", w=1080, h=1920, vcodec="avc1.64002a", ext="mp4", filesize=30_000_000),
            _full_fmt("a140", w=None, h=None, vcodec="none", acodec="mp4a.40.2", ext="m4a", tbr=128, abr=128, filesize=2_000_000),
        ],
    }
    opts = ingest.resolution_options_from_info(info)
    assert opts == [{"height": 2160, "label": "1080p", "estimated_bytes": 32_000_000}]


def test_options_empty_without_formats():
    assert ingest.resolution_options_from_info({}) == []
    assert ingest.resolution_options_from_info({"formats": []}) == []


def test_resolution_class():
    assert ingest.resolution_class(1920, 800) == 1080
    assert ingest.resolution_class(1080, 1920) == 1080
    assert ingest.resolution_class(None, 720) == 720


def test_ingest_uses_same_format_opts(tmp_path, range_ydl):
    s = Settings(_env_file=None, data_dir=tmp_path)
    expected = ingest.ytdl_format_opts(1440)

    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, max_height=1440)
    full_opts = range_ydl.downloads[-1]
    assert full_opts["format"] == expected["format"]
    assert full_opts["format_sort"] == expected["format_sort"]

    range_ydl.downloads.clear()
    ingest_youtube("https://youtu.be/dQw4w9WgXcQ", s, ranges=[[60, 120]], range_max_height=1440)
    range_opts = range_ydl.downloads[-1]
    assert range_opts["format"] == expected["format"]
    assert range_opts["format_sort"] == expected["format_sort"]


def test_ytdl_base_opts_enables_node_js_runtime(tmp_path):
    """Minor V10: deno is not installed; node (nvm, >= 22) must be allowed so YouTube JS challenges get solved."""
    opts = ytdl_base_opts(Settings(_env_file=None, data_dir=tmp_path))
    assert opts["js_runtimes"] == {"deno": {}, "node": {}}


def test_yt_dlp_ejs_solver_installed():
    """Minor V10: the challenge solver scripts come from the yt-dlp-ejs package, not from GitHub at runtime."""
    from yt_dlp.dependencies import yt_dlp_ejs

    assert yt_dlp_ejs is not None
