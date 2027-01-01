import os
import threading
import time
from pathlib import Path

import pytest
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine, init_db
from app.db.tables import Asset, Clip, Job, Project
from app.domain.canvas import CANVASES
from app.domain.render_spec import clip_output_dir
from app.domain.style import default_style
from app.pipeline.render import RenderError
from app.pipeline.render_v2 import PreviewWindow
from app.services import preview as preview_svc
from app.services.preview import (
    PREVIEW_FORMAT_VERSION,
    PREVIEW_KEEP,
    PREVIEW_LEN,
    PreviewRunner,
    preview_dir,
    preview_key,
    preview_window,
)


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


def _fake_probe(path: Path) -> dict:
    name = path.name
    if ".partial.mp4" in name or name.endswith(".mp4") and "preview" in str(path):
        return {"streams": [{"codec_type": "video"}], "format": {"duration": "8.0"}}
    return {
        "streams": [{"codec_type": "video", "width": 1280, "height": 720}, {"codec_type": "audio"}],
        "format": {"duration": "30.0"},
    }


def _seed(
    engine,
    settings,
    *,
    clip_status: str = "proposed",
    project_status: str = "ready",
    layout: str = "fit_blur",
    facecam_box: dict | None = None,
    source_language: str = "id",
    write_source: bool = True,
) -> tuple[str, str]:
    with Session(engine) as s:
        proj = Project(
            status=project_status,
            source_language=source_language,
            target_language="id",
            style=default_style(),
            facecam_box=facecam_box,
        )
        s.add(proj)
        s.commit()
        pid = proj.id
        clip = Clip(
            project_id=pid,
            origin="ai",
            rank=1,
            score=80,
            status=clip_status,
            hook_text="Hook uji",
            pieces=[{"project_id": pid, "start": 0.0, "end": 25.0}],
            layout_segments=[{"start": 0.0, "end": 25.0, "layout": layout, "piece_index": 0}],
            subtitles=[{"id": 0, "start": 0.5, "end": 2.0, "text": "halo semua"}],
            overlays=[],
        )
        s.add(clip)
        s.commit()
        cid = clip.id
    pdir = Path(settings.data_dir) / "projects" / pid
    pdir.mkdir(parents=True, exist_ok=True)
    if write_source:
        (pdir / "source.mp4").write_bytes(b"source-video-bytes")
    return pid, cid


def test_preview_window_clamps():
    assert PREVIEW_LEN == 8.0
    assert PREVIEW_FORMAT_VERSION >= 1
    assert PREVIEW_KEEP == 3
    assert preview_window(0.0, 25.0) == PreviewWindow(0.0, 8.0)
    assert preview_window(20.0, 25.0) == PreviewWindow(17.0, 25.0)
    assert preview_window(3.04, 25.0) == PreviewWindow(3.0, 11.0)
    assert preview_window(2.0, 5.0) == PreviewWindow(0.0, 5.0)
    assert preview_window(30.0, 25.0) == PreviewWindow(17.0, 25.0)


def test_key_changes_on_each_input(engine, settings):
    pid, cid = _seed(engine, settings, facecam_box={"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3})
    sec_pid, _ = _seed(engine, settings)
    pdir = Path(settings.data_dir) / "projects" / pid
    sec_path = Path(settings.data_dir) / "projects" / sec_pid / "source.mp4"
    logo_path = Path(settings.data_dir) / "assets" / "logo1.png"
    logo_path.parent.mkdir(parents=True, exist_ok=True)
    logo_path.write_bytes(b"png1")
    with Session(engine) as s:
        asset = Asset(id="logo1", type="logo", path="assets/logo1.png")
        s.add(asset)
        proj = s.get(Project, pid)
        proj.style = {
            **default_style(),
            "logo": {"enabled": True, "asset_id": "logo1", "anchor": "top-right", "size": 120, "opacity": 0.9},
        }
        s.add(proj)
        s.commit()

    def current_key(win: PreviewWindow = PreviewWindow(0.0, 8.0)) -> str:
        with Session(engine) as s:
            clip = s.get(Clip, cid)
            return preview_key(clip, s, settings, win)

    base = current_key()
    assert len(base) == 16 and all(ch in "0123456789abcdef" for ch in base)
    assert current_key() == base

    # window.start
    assert current_key(PreviewWindow(1.0, 9.0)) != base

    # pieces
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.pieces = [{"project_id": pid, "start": 1.0, "end": 25.0}]
        s.add(clip)
        s.commit()
    assert current_key() != base
    base = current_key()

    # layout_segments
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.layout_segments = [
            {
                "start": 0.0,
                "end": 24.0,
                "layout": "stack",
                "params": {"split": 0.5, "secondary": {"project_id": sec_pid, "start": 2.0}},
                "piece_index": 0,
            }
        ]
        s.add(clip)
        s.commit()
    assert current_key() != base
    base = current_key()

    # secondary source size/mtime
    sec_path.write_bytes(b"changed-secondary-video")
    os.utime(sec_path, (time.time() + 10, time.time() + 10))
    assert current_key() != base
    base = current_key()

    # overlays
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.overlays = [{"id": "o1", "type": "label", "start": 1.0, "end": 3.0, "x": 0.5, "y": 0.5, "text": "hi"}]
        s.add(clip)
        s.commit()
    assert current_key() != base
    base = current_key()

    # style_override
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.style_override = {"hook": {"size": 88}}
        s.add(clip)
        s.commit()
    assert current_key() != base
    base = current_key()

    # hook_text
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.hook_text = "Hook berubah"
        s.add(clip)
        s.commit()
    assert current_key() != base
    base = current_key()

    # subtitles
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.subtitles = [{"id": 0, "start": 0.5, "end": 2.0, "text": "baris berubah"}]
        s.add(clip)
        s.commit()
    assert current_key() != base
    base = current_key()

    # project base style
    with Session(engine) as s:
        proj = s.get(Project, pid)
        proj.style = {**proj.style, "subtitle": {**proj.style["subtitle"], "size": 90}}
        s.add(proj)
        s.commit()
    assert current_key() != base
    base = current_key()

    # logo mtime
    os.utime(logo_path, (time.time() + 20, time.time() + 20))
    assert current_key() != base
    base = current_key()

    # project facecam_box
    with Session(engine) as s:
        proj = s.get(Project, pid)
        proj.facecam_box = {"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.4}
        s.add(proj)
        s.commit()
    assert current_key() != base
    base = current_key()

    # source language
    with Session(engine) as s:
        proj = s.get(Project, pid)
        proj.source_language = "en"
        s.add(proj)
        s.commit()
    assert current_key() != base
    base = current_key()

    # primary source size/mtime
    (pdir / "source.mp4").write_bytes(b"new-primary-source-data")
    os.utime(pdir / "source.mp4", (time.time() + 30, time.time() + 30))
    assert current_key() != base


def test_request_returns_ready_when_file_exists(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        win = preview_window(2.0, 25.0)
        key = preview_key(clip, s, settings, win)
        pdir = preview_dir(clip, settings)
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / f"{key}.mp4").write_bytes(b"cached")

    called = False

    def fail_run(*_a, **_kw):
        nonlocal called
        called = True

    monkeypatch.setattr(preview_svc, "_run", fail_run)
    runner = PreviewRunner()
    st = runner.request(engine, settings, cid, 2.0)
    assert st.state == "ready"
    assert st.key == key
    assert st.window == win
    assert not called


def test_request_starts_then_ready(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)

    gate = threading.Event()

    def fake_run(cmd, on_progress, stop_event):
        if on_progress:
            on_progress(4.0)
        gate.wait(timeout=3.0)
        Path(cmd[-1]).write_bytes(b"fake-preview-mp4")

    monkeypatch.setattr(preview_svc, "_run", fake_run)
    runner = PreviewRunner()
    st = runner.request(engine, settings, cid, 1.0)
    assert st.state == "running"
    assert st.window == PreviewWindow(1.0, 9.0)

    gate.set()
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(cid, st.key)
        if cur and cur.state == "ready":
            break
        time.sleep(0.01)

    cur = runner.status(cid, st.key)
    assert cur is not None and cur.state == "ready" and cur.progress == 1.0
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        pdir = preview_dir(clip, settings)
    assert (pdir / f"{st.key}.mp4").is_file()
    assert (pdir / f"{st.key}.ass").is_file()


def test_new_key_cancels_running(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)

    started1 = threading.Event()
    calls: list[str] = []

    def fake_run(cmd, on_progress, stop_event):
        out_path = Path(cmd[-1])
        calls.append(out_path.name)
        if len(calls) == 1:
            out_path.write_bytes(b"partial-1")
            started1.set()
            assert stop_event.wait(timeout=3.0)
            raise preview_svc._PreviewCancelled()
        out_path.write_bytes(b"mp4-2")

    monkeypatch.setattr(preview_svc, "_run", fake_run)
    runner = PreviewRunner()
    st1 = runner.request(engine, settings, cid, 0.0)
    assert started1.wait(timeout=2.0)

    st2 = runner.request(engine, settings, cid, 5.0)
    assert st2.key != st1.key

    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur2 = runner.status(cid, st2.key)
        if cur2 and cur2.state == "ready":
            break
        time.sleep(0.01)

    cur1 = runner.status(cid, st1.key)
    assert cur1 is not None and cur1.state == "cancelled"
    with Session(engine) as s:
        pdir = preview_dir(s.get(Clip, cid), settings)
    assert not (pdir / f"{st1.key}.partial.mp4").exists()
    assert not (pdir / f"{st1.key}.mp4").exists()
    assert (pdir / f"{st2.key}.mp4").is_file()


def test_same_key_joins_running(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)

    started = threading.Event()
    release = threading.Event()
    run_count = 0

    def fake_run(cmd, on_progress, stop_event):
        nonlocal run_count
        run_count += 1
        started.set()
        release.wait(timeout=3.0)
        Path(cmd[-1]).write_bytes(b"mp4")

    monkeypatch.setattr(preview_svc, "_run", fake_run)
    runner = PreviewRunner()
    st1 = runner.request(engine, settings, cid, 2.0)
    assert started.wait(timeout=2.0)
    st2 = runner.request(engine, settings, cid, 2.02)  # rounds to same 2.0 -> same key
    assert st1.key == st2.key
    assert st2.state == "running"
    assert run_count == 1

    release.set()
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(cid, st1.key)
        if cur and cur.state == "ready":
            break
        time.sleep(0.01)
    assert run_count == 1


def test_keeps_three_latest(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)

    def fake_run(cmd, on_progress, stop_event):
        Path(cmd[-1]).write_bytes(b"mp4")

    monkeypatch.setattr(preview_svc, "_run", fake_run)
    runner = PreviewRunner()
    keys: list[str] = []
    for at in (0.0, 2.0, 4.0, 6.0, 8.0):
        st = runner.request(engine, settings, cid, at)
        keys.append(st.key)
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            cur = runner.status(cid, st.key)
            if cur and cur.state == "ready":
                break
            time.sleep(0.005)
        assert runner.status(cid, st.key).state == "ready"

    with Session(engine) as s:
        pdir = preview_dir(s.get(Clip, cid), settings)
    mp4s = sorted(p.stem for p in pdir.glob("*.mp4"))
    asses = sorted(p.stem for p in pdir.glob("*.ass"))
    assert mp4s == sorted(keys[-3:])
    assert asses == sorted(keys[-3:])


def test_ready_comes_after_the_old_files_are_removed(engine, settings, monkeypatch):
    """Otherwise whoever sees ``ready`` can still find a file that is about to disappear."""
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    monkeypatch.setattr(preview_svc, "_run", lambda cmd, on_progress, stop_event: Path(cmd[-1]).write_bytes(b"mp4"))
    runner = PreviewRunner()
    prune, states = runner._prune_dir, []

    def watched_prune(clip_id: str, pdir: Path, keep_key: str) -> None:
        states.append(runner.status(clip_id, keep_key).state)
        prune(clip_id, pdir, keep_key)

    monkeypatch.setattr(runner, "_prune_dir", watched_prune)
    key = runner.request(engine, settings, cid, 0.0).key
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline and not (states and runner.status(cid, key).state == "ready"):
        time.sleep(0.005)
    assert runner.status(cid, key).state == "ready"
    assert states == ["running"]


def test_proposed_clip_allowed(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings, clip_status="proposed")
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    monkeypatch.setattr(preview_svc, "_run", lambda cmd, _cb, _ev: Path(cmd[-1]).write_bytes(b"mp4"))

    runner = PreviewRunner()
    st = runner.request(engine, settings, cid, 0.0)
    assert st.state == "running"
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(cid, st.key)
        if cur and cur.state == "ready":
            break
        time.sleep(0.01)
    assert runner.status(cid, st.key).state == "ready"


def test_missing_source_is_409(engine, settings):
    # Missing file on disk
    _, cid_missing = _seed(engine, settings, write_source=False)
    runner = PreviewRunner()
    with pytest.raises(AppError) as exc1:
        runner.request(engine, settings, cid_missing, 0.0)
    assert exc1.value.status == 409
    assert exc1.value.code == "PREVIEW_UNAVAILABLE"

    # Archived project
    _, cid_arch = _seed(engine, settings, project_status="archived", write_source=False)
    with pytest.raises(AppError) as exc2:
        runner.request(engine, settings, cid_arch, 0.0)
    assert exc2.value.status == 409
    assert exc2.value.code == "PREVIEW_UNAVAILABLE"

    # Empty pieces
    pid, cid_empty = _seed(engine, settings)
    with Session(engine) as s:
        clip = s.get(Clip, cid_empty)
        clip.pieces = []
        s.add(clip)
        s.commit()
    with pytest.raises(AppError) as exc3:
        runner.request(engine, settings, cid_empty, 0.0)
    assert exc3.value.status == 409
    assert exc3.value.code == "PREVIEW_UNAVAILABLE"


def test_facecam_without_box_is_409(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings, layout="facecam_gameplay", facecam_box=None)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    runner = PreviewRunner()
    with pytest.raises(AppError) as exc:
        runner.request(engine, settings, cid, 0.0)
    assert exc.value.status == 409
    assert exc.value.code == "PREVIEW_UNAVAILABLE"


def test_does_not_touch_final_or_subs(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings, clip_status="rendered")
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    monkeypatch.setattr(preview_svc, "_run", lambda cmd, _cb, _ev: Path(cmd[-1]).write_bytes(b"preview"))

    with Session(engine) as s:
        clip = s.get(Clip, cid)
        out_dir = clip_output_dir(clip, settings)
    out_dir.mkdir(parents=True, exist_ok=True)
    final_mp4 = out_dir / "final.mp4"
    subs_ass = out_dir / "subs.ass"
    final_mp4.write_bytes(b"real-final-mp4")
    subs_ass.write_text("real-subs-ass", encoding="utf-8")
    before_final_stat = final_mp4.stat()
    before_subs_stat = subs_ass.stat()

    runner = PreviewRunner()
    st = runner.request(engine, settings, cid, 0.0)
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(cid, st.key)
        if cur and cur.state == "ready":
            break
        time.sleep(0.01)

    assert final_mp4.read_bytes() == b"real-final-mp4"
    assert subs_ass.read_text(encoding="utf-8") == "real-subs-ass"
    assert final_mp4.stat().st_mtime_ns == before_final_stat.st_mtime_ns
    assert subs_ass.stat().st_mtime_ns == before_subs_stat.st_mtime_ns
    with Session(engine) as s:
        assert s.get(Clip, cid).status == "rendered"
        assert s.exec(select(Job)).all() == []


def test_compilation_clip_uses_clip_output_dir(engine, settings, monkeypatch):
    pid1, _ = _seed(engine, settings)
    pid2, _ = _seed(engine, settings)
    with Session(engine) as s:
        comp = Clip(
            project_id=None,
            kind="compilation",
            origin="manual",
            rank=1,
            score=0,
            status="proposed",
            style=default_style(),
            pieces=[
                {"project_id": pid1, "start": 0.0, "end": 5.0},
                {"project_id": pid2, "start": 0.0, "end": 5.0},
            ],
            layout_segments=[
                {"start": 0.0, "end": 5.0, "layout": "fit_blur", "piece_index": 0},
                {"start": 5.0, "end": 10.0, "layout": "fit_blur", "piece_index": 1},
            ],
            subtitles=[],
            overlays=[],
        )
        s.add(comp)
        s.commit()
        comp_id = comp.id

    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    monkeypatch.setattr(preview_svc, "_run", lambda cmd, _cb, _ev: Path(cmd[-1]).write_bytes(b"comp-prev"))

    runner = PreviewRunner()
    st = runner.request(engine, settings, comp_id, 1.0)
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(comp_id, st.key)
        if cur and cur.state == "ready":
            break
        time.sleep(0.01)
    assert runner.status(comp_id, st.key).state == "ready"
    expected_dir = Path(settings.data_dir) / "compilations" / comp_id / "preview"
    assert (expected_dir / f"{st.key}.mp4").is_file()


def test_join_race_recomputes_when_active_finishes_before_second_lock(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    monkeypatch.setattr(preview_svc, "_run", lambda cmd, _cb, _ev: Path(cmd[-1]).write_bytes(b"ok"))

    runner = PreviewRunner()
    orig_build = runner._build_spec_and_cmd

    def racy_build(*args, **kwargs):
        res = orig_build(*args, **kwargs)
        if kwargs.get("allow_join", True):
            # Simulate another thread completing/clearing _active right after _build_spec_and_cmd
            # saw the running job and released _state_lock (before final mp4 existed or after cancel).
            fake_active = preview_svc._RunHandle(
                clip_id=cid,
                key=res[1],
                partial=res[2] / f"{res[1]}.partial.mp4",
                status=preview_svc.PreviewStatus(
                    key=res[1], state="cancelled", progress=0.0, window=res[0], message=None
                ),
            )
            fake_active.done_event.set()
            with runner._state_lock:
                runner._active = None
                runner._statuses[(cid, res[1])] = fake_active.status
        return res

    # Seed an active handle so orig_build takes the join shortcut, then racy_build clears it
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        win = preview_window(0.0, 20.0)
        key = preview_key(clip, s, settings, win)
        pdir = preview_dir(clip, settings)
    runner._active = preview_svc._RunHandle(
        clip_id=cid,
        key=key,
        partial=pdir / f"{key}.partial.mp4",
        status=preview_svc.PreviewStatus(key=key, state="running", progress=0.0, window=win, message=None),
    )
    monkeypatch.setattr(runner, "_build_spec_and_cmd", racy_build)

    st = runner.request(engine, settings, cid, 0.0)
    assert st.state == "running"
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(cid, st.key)
        if cur and cur.state != "running":
            break
        time.sleep(0.01)
    assert runner.status(cid, st.key).state == "ready"


def test_malformed_secondary_start_returns_409_not_500(engine, settings):
    pid, cid = _seed(engine, settings)
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.layout_segments = [
            {
                "start": 0.0,
                "end": 10.0,
                "layout": "stack",
                "piece_index": 0,
                "params": {"secondary": {"project_id": pid, "start": "not-a-float"}},
            }
        ]
        s.add(clip)
        s.commit()

    runner = PreviewRunner()
    with pytest.raises(AppError) as exc:
        runner.request(engine, settings, cid, 0.0)
    assert exc.value.status == 409
    assert exc.value.code == "PREVIEW_UNAVAILABLE"


def test_run_popen_paths_and_worker_failure(engine, settings, monkeypatch):
    # 1. Missing ffmpeg binary
    monkeypatch.setattr(preview_svc.shutil, "which", lambda _name: None)
    with pytest.raises(RenderError) as missing_exc:
        preview_svc._run(["ffmpeg", "-i", "in.mp4"], None, threading.Event())
    assert missing_exc.value.code == "FFMPEG_MISSING"

    monkeypatch.setattr(preview_svc.shutil, "which", lambda _name: "/usr/bin/ffmpeg")

    class _FakeProc:
        def __init__(self, stdout_lines=None, returncode=0, hang=False):
            self.stdout = iter(stdout_lines or [])
            self.stderr = iter(["err detail\n"])
            self._rc = returncode
            self._hang = hang
            self.killed = False

        def poll(self):
            if self.killed:
                return -9
            return None if self._hang else self._rc

        @property
        def returncode(self):
            return -9 if self.killed else self._rc

        def kill(self):
            self.killed = True

        def wait(self, timeout=None):
            return self.returncode

    # 2. Progress reporting + exit 0
    seen = []
    monkeypatch.setattr(
        preview_svc.subprocess,
        "Popen",
        lambda *a, **kw: _FakeProc(stdout_lines=["out_time_ms=2500000\n", "out_time_ms=bad\n"], returncode=0),
    )
    preview_svc._run(["ffmpeg", "-i", "in.mp4"], seen.append, threading.Event())
    assert seen == [2.5]

    # 3. Stop event cancels active process
    stop_ev = threading.Event()
    stop_ev.set()
    cancel_proc = _FakeProc(hang=True)
    monkeypatch.setattr(preview_svc.subprocess, "Popen", lambda *a, **kw: cancel_proc)
    with pytest.raises(preview_svc._PreviewCancelled):
        preview_svc._run(["ffmpeg", "-i", "in.mp4"], None, stop_ev)
    assert cancel_proc.killed is True

    # 4. Stall timeout kills hanging process
    stall_proc = _FakeProc(hang=True)
    monkeypatch.setattr(preview_svc.subprocess, "Popen", lambda *a, **kw: stall_proc)
    with pytest.raises(RenderError) as stall_exc:
        preview_svc._run(["ffmpeg", "-i", "in.mp4"], None, threading.Event(), stall_timeout=0.05)
    assert stall_exc.value.code == "RENDER_STALLED"
    assert stall_proc.killed is True

    # 5. Non-zero exit raises RENDER_FAILED
    monkeypatch.setattr(
        preview_svc.subprocess,
        "Popen",
        lambda *a, **kw: _FakeProc(stdout_lines=[], returncode=1),
    )
    with pytest.raises(RenderError) as fail_exc:
        preview_svc._run(["ffmpeg", "-i", "in.mp4"], None, threading.Event())
    assert fail_exc.value.code == "RENDER_FAILED"

    # 5. Worker surfaces RENDER_FAILED status message
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)

    def _boom(_cmd, _cb, _ev):
        raise RenderError("RENDER_FAILED", "encode crash")

    monkeypatch.setattr(preview_svc, "_run", _boom)
    runner = PreviewRunner()
    st = runner.request(engine, settings, cid, 0.0)
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(cid, st.key)
        if cur and cur.state != "running":
            break
        time.sleep(0.01)
    final_st = runner.status(cid, st.key)
    assert final_st.state == "failed"
    assert "encode crash" in (final_st.message or "")


def test_prune_ignores_locked_file_and_cleans_status_entries(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    monkeypatch.setattr(preview_svc, "_run", lambda cmd, _cb, _ev: Path(cmd[-1]).write_bytes(b"ok"))

    runner = PreviewRunner()
    keys = []
    for t in (0.0, 4.0, 8.0, 12.0):
        st = runner.request(engine, settings, cid, t)
        keys.append(st.key)
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            cur = runner.status(cid, st.key)
            if cur and cur.state == "ready":
                break
            time.sleep(0.005)
        assert runner.status(cid, st.key).state == "ready"

    # Oldest status entry should have been pruned along with its file; the runner prunes after it reports "ready".
    deadline = time.monotonic() + 3.0
    while runner.status(cid, keys[0]) is not None and time.monotonic() < deadline:
        time.sleep(0.005)
    assert runner.status(cid, keys[0]) is None
    assert runner.status(cid, keys[-1]) is not None

    # Now simulate a Windows file lock during prune: must not raise
    orig_unlink = Path.unlink

    def blocked_unlink(self, missing_ok=False):
        if self.suffix == ".mp4":
            raise PermissionError("file in use")
        return orig_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", blocked_unlink)
    runner._prune_dir(cid, preview_dir(Session(engine).get(Clip, cid), settings), keys[-1])
    assert runner.status(cid, keys[-1]) is not None


def test_runner_status_updates_progress_while_running_and_handles_locked_prev_partial(
    engine, settings, monkeypatch
):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)

    prog_reported = threading.Event()
    release_first = threading.Event()
    run_calls = 0

    def controlled_run(cmd, cb, stop_ev):
        nonlocal run_calls
        run_calls += 1
        if run_calls == 1:
            if cb is not None:
                cb(4.0)  # 4s / 8s = 0.5 progress
            prog_reported.set()
            release_first.wait(timeout=3.0)
            if stop_ev.is_set():
                raise preview_svc._PreviewCancelled()
        Path(cmd[-1]).write_bytes(b"ok")

    monkeypatch.setattr(preview_svc, "_run", controlled_run)
    runner = PreviewRunner()
    st1 = runner.request(engine, settings, cid, 0.0)
    assert prog_reported.wait(timeout=2.0)

    mid = runner.status(cid, st1.key)
    assert mid is not None
    assert mid.state == "running"
    assert mid.progress == pytest.approx(0.5, abs=0.01)

    # Simulate locked partial on cancel cleanup when switching to a new key
    orig_unlink = Path.unlink

    def locked_partial_unlink(self, missing_ok=False):
        if self.name.endswith(".partial.mp4"):
            raise PermissionError("locked by exiting ffmpeg")
        return orig_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", locked_partial_unlink)
    release_first.set()
    st2 = runner.request(engine, settings, cid, 12.0)
    assert st2.key != st1.key

    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = runner.status(cid, st2.key)
        if cur and cur.state == "ready":
            break
        time.sleep(0.01)
    assert runner.status(cid, st2.key).state == "ready"


def test_preview_format_version_is_3(engine, settings, monkeypatch):
    assert PREVIEW_FORMAT_VERSION == 3
    _, cid = _seed(engine, settings)
    win = preview_window(0.0, 20.0)
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        key_v3 = preview_key(clip, s, settings, win)
        monkeypatch.setattr(preview_svc, "PREVIEW_FORMAT_VERSION", 2)
        key_v2 = preview_key(clip, s, settings, win)
        monkeypatch.setattr(preview_svc, "PREVIEW_FORMAT_VERSION", 1)
        key_v1 = preview_key(clip, s, settings, win)
    assert key_v3 != key_v2
    assert key_v3 != key_v1


def test_preview_key_unchanged_without_effects(engine, settings, monkeypatch):
    import hashlib
    import json

    _, cid = _seed(engine, settings)
    win = preview_window(0.0, 25.0)
    captured_payloads: list[dict] = []
    real_dumps = json.dumps

    def spy_dumps(obj, *args, **kwargs):
        if isinstance(obj, dict) and "layout_segments" in obj and "window_start" in obj:
            captured_payloads.append(dict(obj))
        return real_dumps(obj, *args, **kwargs)

    monkeypatch.setattr(preview_svc.json, "dumps", spy_dumps)
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        assert clip.effects == []
        k_actual = preview_key(clip, s, settings, win)
    assert len(captured_payloads) == 1
    payload = captured_payloads[0]
    expected_keys = {
        "v",
        "window_start",
        "window_end",
        "pieces",
        "layout_segments",
        "overlays",
        "style_override",
        "base_style",
        "hook_text",
        "subtitles",
        "logo",
        "facecam_boxes",
        "language",
        "piece_stats",
        "secondary_stats",
    }
    assert set(payload.keys()) == expected_keys
    assert "effects" not in payload
    pre_v15d_raw = real_dumps(
        {k: payload[k] for k in expected_keys},
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    assert k_actual == hashlib.sha1(pre_v15d_raw).hexdigest()[:16]


def test_preview_key_changes_with_effects(engine, settings):
    _, cid = _seed(engine, settings)
    win = preview_window(0.0, 25.0)
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        k_empty = preview_key(clip, s, settings, win)
        clip.effects = [{"id": "z1", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "smooth"}]
        s.add(clip)
        s.commit()
        k_fx = preview_key(s.get(Clip, cid), s, settings, win)
    assert k_fx != k_empty


def test_audio_never_reaches_the_silent_render_even_when_a_file_is_gone(engine, settings, monkeypatch):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    commands = []
    for audio in ({}, {"music": {"asset_id": "hilang"}, "voice_volume": 10}):
        with Session(engine) as s:
            clip = s.get(Clip, cid)
            clip.audio = audio
            s.add(clip)
            s.commit()
        _, key, _, state, cmd = PreviewRunner()._build_spec_and_cmd(engine, settings, cid, 0.0)
        commands.append((key, state, cmd))
    assert commands[0] == commands[1] and commands[0][1] == "run"


@pytest.mark.parametrize("fails", [False, True])
def test_long_command_goes_through_a_file(engine, settings, monkeypatch, fails):
    _, cid = _seed(engine, settings)
    monkeypatch.setattr(preview_svc, "_probe", _fake_probe)
    monkeypatch.setattr("app.pipeline.render._probe", _fake_probe)
    monkeypatch.setattr(preview_svc, "build_render_command_v2",
                        lambda spec, partial, window: ["ffmpeg", "-filter_complex", "x" * 31_000, str(partial)])
    seen = []

    def fake_run(cmd, _cb, _ev):
        seen.append((cmd[1], Path(cmd[2]).read_text(encoding="utf-8")))
        if fails:
            raise RenderError("RENDER_FAILED", "gagal")
        Path(cmd[-1]).write_bytes(b"ok")

    monkeypatch.setattr(preview_svc, "_run", fake_run)
    monkeypatch.setattr(preview_svc, "finalize_preview_output", lambda partial, final, dur: partial.replace(final))
    runner = PreviewRunner()
    runner.request(engine, settings, cid, 0.0)
    active = runner._active
    if active is not None:
        assert active.done_event.wait(timeout=3.0)
    assert seen == [("-/filter_complex", "x" * 31_000)]
    assert not list(settings.data_dir.rglob("*.graph.txt"))


def _portable_clip(aspect: str) -> Clip:
    """A clip whose key depends on no path, so it can be compared with a literal."""
    return Clip(id="c1", project_id=None, kind="compilation", origin="manual", rank=1, score=80, hook_text="Hook uji",
                pieces=[{"project_id": "p1", "start": 0.0, "end": 25.0}],
                layout_segments=[{"start": 0.0, "end": 25.0, "layout": "fit_blur", "piece_index": 0}],
                subtitles=[{"id": 0, "start": 0.5, "end": 2.0, "text": "halo semua"}], overlays=[], aspect=aspect)


def test_preview_key_depends_on_aspect_but_old_portrait_previews_stay_valid(engine, settings):
    with Session(engine) as s:
        keys = {a: preview_key(_portable_clip(a), s, settings, preview_window(0.0, 25.0)) for a in CANVASES}
    assert keys["9:16"] == "6c3ac2f6e6bf7c58"  # recorded at fd7cd16
    assert len(set(keys.values())) == len(CANVASES)


@pytest.mark.parametrize("override", [
    {"hook": {"mark_color": "#FF0000"}},
    {"subtitle": {"highlight_box": {"colors": ["#FF0000", "#00FF00"]}}},
])
def test_filled_keyword_style_keys_change_the_key(engine, settings, monkeypatch, override):
    """The empty V25a keys are left out of the key; set ones must not be, in the base style or in the clip."""
    base = {"value": {}}
    monkeypatch.setattr(preview_svc, "clip_base_style", lambda session, clip: base["value"])
    window = preview_window(0.0, 25.0)
    clip = _portable_clip("9:16")
    with Session(engine) as s:
        plain = preview_key(clip, s, settings, window)
        base["value"] = override
        in_base = preview_key(clip, s, settings, window)
        base["value"], clip.style_override = {}, override
        in_clip = preview_key(clip, s, settings, window)
    assert len({plain, in_base, in_clip}) == 3


def test_title_marks_change_the_key_only_when_set(engine, settings):
    clip = _portable_clip("9:16")
    window = preview_window(0.0, 25.0)
    with Session(engine) as s:
        clip.hook_marks = []
        assert preview_key(clip, s, settings, window) == "6c3ac2f6e6bf7c58"  # the key from before V25a
        clip.hook_marks = [{"i": 0, "by": "user"}]
        assert preview_key(clip, s, settings, window) != "6c3ac2f6e6bf7c58"


def test_key_follows_the_source_name_only_while_the_label_shows(engine, settings):
    pid, cid = _seed(engine, settings)

    def key(name: str, label_on: bool, look: dict | None = None) -> str:
        with Session(engine) as s:
            project, clip = s.get(Project, pid), s.get(Clip, cid)
            project.source_name, clip.source_label_on = name, label_on
            clip.style_override = {"source_label": look} if look else {}
            s.add_all([project, clip])
            s.commit()
            return preview_key(clip, s, settings, PreviewWindow(0.0, 8.0))

    look = {"color": "#FF0000"}
    assert key("Ani", False) == key("Budi", False) == key("Ani", False, look)
    assert key("Ani", True) != key("Ani", True, look)
    assert len({key("Ani", False), key("Ani", True), key("Budi", True)}) == 3


def test_preview_key_without_a_cover_is_unchanged(engine, settings, monkeypatch):
    """Same key as before covers existed (V22), so previews rendered earlier stay valid."""
    monkeypatch.setattr(preview_svc, "_file_stat", lambda path: ("source.mp4", 1000, 2000))
    piece = {"project_id": "p1", "start": 0.0, "end": 25.0}
    with Session(engine) as s:
        s.add(Project(id="p1", status="ready", source_language="id", target_language="id", style={}))
        s.commit()
        clip = Clip(
            id="c1", project_id="p1", origin="ai", rank=1, score=80, status="proposed", hook_text="Hook uji",
            pieces=[piece],
            layout_segments=[{"start": 0.0, "end": 25.0, "layout": "fit_blur", "piece_index": 0}],
            subtitles=[{"id": 0, "start": 0.5, "end": 2.0, "text": "halo semua"}],
        )
        s.add(clip)
        s.commit()
        assert preview_key(clip, s, settings, PreviewWindow(0.0, 8.0)) == "217b9f769f17f913"


@pytest.mark.parametrize("outro, moved", [
    ({"kind": "kartu", "duration": 3.0, "preset": "polos_warna", "pictures": []}, True),
    ({"kind": "video", "duration": 3.0, "asset_id": "v1"}, False),
])
def test_key_follows_a_label_that_moves_to_the_outro_card(engine, settings, outro, moved):
    pid, cid = _seed(engine, settings)
    with Session(engine) as s:
        project, clip = s.get(Project, pid), s.get(Clip, cid)
        project.source_name, clip.source_label_on = "Budi", True
        clip.style_override = {"source_label": {"timing": "outro"}}
        window = PreviewWindow(0.0, 8.0)
        before = preview_key(clip, s, settings, window)
        clip.bumpers = {"intro": None, "outro": outro}
        assert (preview_key(clip, s, settings, window) != before) is moved


def test_preview_key_ignores_idle_panel_and_label_without_names(engine, settings):
    pid, cid = _seed(engine, settings)
    window = PreviewWindow(0.0, 8.0)

    def key(override: dict, *, segs: list[dict] | None = None, base_patch: dict | None = None) -> str:
        with Session(engine) as s:
            proj, clip = s.get(Project, pid), s.get(Clip, cid)
            proj.style = {**default_style(), **(base_patch or {})}
            clip.style_override = override
            if segs is not None:
                clip.layout_segments = segs
            s.add_all([proj, clip])
            s.commit()
            return preview_key(clip, s, settings, window)

    plain = key({})
    assert key({"title_panel": {"color": "#FF0000"}}) == plain
    assert key({"name_label": {"color": "#FF0000"}}) == plain
    assert key({"hook": {"font_family": "Anton"}}) != plain
    assert key({"title_panel": {"enabled": True}}) != plain

    base_on = {"title_panel": {**default_style()["title_panel"], "enabled": True}}
    active_key = key({}, base_patch=base_on)
    assert key({"title_panel": {"color": "#FF0000"}}, base_patch=base_on) != active_key
    assert key({"title_panel": {"enabled": False}}, base_patch=base_on) != active_key

    named_segs = [{"start": 0.0, "end": 25.0, "layout": "fit_blur", "piece_index": 0, "person": {"name": "Budi"}}]
    named_key = key({}, segs=named_segs)
    assert named_key != plain
    assert key({"name_label": {"color": "#FF0000"}}, segs=named_segs) != named_key
