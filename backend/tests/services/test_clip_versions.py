"""Tests for clip version rules, duplicate/aspect enforcement, and group summaries (V20d-1)."""
import threading
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event
from sqlmodel import Session, select

from app.core.errors import AppError
from app.db.tables import Clip, Job, Project
from app.services.clip_duplicate import duplicate_clip
from app.services.clip_versions import groups_for
from app.services.clips import RejectBelowResult, bulk, get_clip, patch_clip, reject, reject_below, restore

T0 = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)


def _clip_count(engine) -> int:
    with Session(engine) as s:
        return len(s.exec(select(Clip.id)).all())


@pytest.fixture
def family(engine, settings, make_clip) -> dict[str, Clip]:
    primary = make_clip(status="ready", aspect="9:16")
    wide = duplicate_clip(engine, primary.id, "16:9", settings=settings)
    square = duplicate_clip(engine, primary.id, "1:1", settings=settings)
    return {"9:16": primary, "16:9": wide, "1:1": square}


@pytest.fixture
def twins(engine, make_clip) -> list[Clip]:
    """Legacy pre-V20d duplicate versions sharing the same 16:9 aspect."""
    primary = make_clip(status="ready", aspect="9:16", created_at=T0)
    t1 = make_clip(status="ready", aspect="16:9", version_of=primary.id, created_at=T0 + timedelta(minutes=1))
    t2 = make_clip(status="ready", aspect="16:9", version_of=primary.id, created_at=T0 + timedelta(minutes=2))
    return [t1, t2]


def test_duplicate_points_to_the_primary_clip(engine, settings, make_clip):
    primary = make_clip(status="ready")
    wide = duplicate_clip(engine, primary.id, "16:9", settings=settings)
    square = duplicate_clip(engine, wide.id, "1:1", settings=settings)
    assert (wide.version_of, square.version_of) == (primary.id, primary.id)


@pytest.mark.parametrize("aspect", ["9:16", "16:9"])
@pytest.mark.parametrize("start_from", ["primary", "version"])
def test_duplicate_refuses_a_used_aspect(engine, settings, make_clip, aspect, start_from):
    primary = make_clip(status="ready", aspect="9:16")
    version = duplicate_clip(engine, primary.id, "16:9", settings=settings)
    source = primary if start_from == "primary" else version
    with pytest.raises(AppError) as exc:
        duplicate_clip(engine, source.id, aspect, settings=settings)
    assert (exc.value.code, exc.value.message) == (
        "INVALID_STATE",
        f"Versi {aspect} sudah ada. Buka versi itu atau pilih rasio lain.",
    )
    assert _clip_count(engine) == 2


def test_two_requests_at_once_make_one_version(engine, settings, make_clip):
    primary = make_clip(status="ready", aspect="9:16")
    barrier = threading.Barrier(2)
    outcomes: list[str] = []
    lock = threading.Lock()

    def run() -> None:
        barrier.wait()
        try:
            duplicate_clip(engine, primary.id, "16:9", settings=settings)
            result = "ok"
        except AppError as exc:
            result = exc.code
        with lock:
            outcomes.append(result)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=15)

    assert sorted(outcomes) == ["INVALID_STATE", "ok"]
    assert _clip_count(engine) == 2


def test_change_aspect_refuses_a_used_one(engine, family):
    original_hook = family["1:1"].hook_text
    with pytest.raises(AppError) as exc:
        patch_clip(engine, family["1:1"].id, {"aspect": "16:9", "hook_text": "baru"})
    assert (exc.value.code, exc.value.message) == (
        "INVALID_STATE",
        "Versi 16:9 sudah ada. Buka versi itu atau pilih rasio lain.",
    )
    assert get_clip(engine, family["1:1"].id).hook_text == original_hook
    assert patch_clip(engine, family["1:1"].id, {"aspect": "4:5"}).aspect == "4:5"
    assert patch_clip(engine, family["9:16"].id, {"aspect": "1:1"}).aspect == "1:1"


def test_old_twins_stay_editable(engine, twins):
    updated = patch_clip(engine, twins[1].id, {"aspect": "16:9", "hook_text": "baru"})
    assert updated.hook_text == "baru"


def test_unrelated_clips_may_share_the_same_aspect(engine, settings, make_clip):
    a = make_clip(status="ready", aspect="9:16")
    b = make_clip(status="ready", aspect="9:16")
    copy_a = duplicate_clip(engine, a.id, "16:9", settings=settings)
    copy_b = duplicate_clip(engine, b.id, "16:9", settings=settings)
    assert (copy_a.aspect, copy_b.aspect) == ("16:9", "16:9")
    assert copy_a.version_of == a.id and copy_b.version_of == b.id


def test_groups_for_single_clip(engine, make_clip):
    solo = make_clip(status="ready", aspect="4:5")
    with Session(engine) as s:
        groups = groups_for(s, [solo])
    assert groups == {
        solo.id: {
            "primary_id": solo.id,
            "members": [{"id": solo.id, "aspect": "4:5", "status": "ready"}],
        }
    }


def test_groups_for_uses_one_select_regardless_of_clip_count(engine, make_clip):
    clips = [make_clip(status="ready", aspect="9:16", rank=i) for i in range(1, 13)]
    for parent in clips[:2]:
        make_clip(status="rendered", aspect="16:9", version_of=parent.id)

    def count_selects(subset: list[Clip]) -> int:
        selects = 0

        def on_exec(_conn, _cursor, statement, _params, _ctx, _many) -> None:
            nonlocal selects
            if statement.lstrip().upper().startswith("SELECT"):
                selects += 1

        event.listen(engine, "before_cursor_execute", on_exec)
        try:
            with Session(engine) as s:
                groups_for(s, subset)
        finally:
            event.remove(engine, "before_cursor_execute", on_exec)
        return selects

    assert count_selects(clips[:2]) == 1
    assert count_selects(clips) == 1


def test_reject_version_refused_and_keeps_queued_job(engine, family):
    wide = family["16:9"]
    with Session(engine) as s:
        s.add(Job(id="j_wide", type="render", project_id=wide.project_id, clip_id=wide.id, status="queued"))
        s.commit()
    with pytest.raises(AppError) as exc:
        reject(engine, wide.id)
    assert (exc.value.code, exc.value.message) == (
        "INVALID_STATE",
        "Versi tidak bisa ditolak. Pakai Hapus.",
    )
    assert get_clip(engine, wide.id).status == "ready"
    with Session(engine) as s:
        assert s.get(Job, "j_wide").status == "queued"


def test_reject_primary_with_versions_refused_until_versions_removed(engine, family):
    primary = family["9:16"]
    with Session(engine) as s:
        s.add(Job(id="j_prim", type="render", project_id=primary.project_id, clip_id=primary.id, status="queued"))
        s.commit()
    with pytest.raises(AppError) as exc:
        reject(engine, primary.id)
    assert (exc.value.code, exc.value.message) == (
        "INVALID_STATE",
        "Klip ini masih punya versi 16:9, 1:1. Hapus versinya dulu.",
    )
    assert get_clip(engine, primary.id).status == "ready"
    with Session(engine) as s:
        assert s.get(Job, "j_prim").status == "queued"
        s.delete(s.get(Clip, family["16:9"].id))
        s.delete(s.get(Clip, family["1:1"].id))
        s.commit()
    assert reject(engine, primary.id).status == "rejected"
    assert restore(engine, primary.id).status == "proposed"


def test_bulk_reject_skips_primary_and_version(engine, family, make_clip):
    solo = make_clip(status="proposed", aspect="9:16", rank=9)
    res = bulk(engine, [family["9:16"].id, family["16:9"].id, solo.id], "reject")
    assert res == {
        "ok": [solo.id],
        "errors": {
            family["9:16"].id: "INVALID_STATE",
            family["16:9"].id: "INVALID_STATE",
        },
    }
    assert get_clip(engine, solo.id).status == "rejected"
    assert get_clip(engine, family["9:16"].id).status == "ready"
    assert get_clip(engine, family["16:9"].id).status == "ready"


def _make_scored(engine, make_clip, score: int, **fields) -> Clip:
    clip = make_clip(**fields)
    with Session(engine, expire_on_commit=False) as s:
        row = s.get(Clip, clip.id)
        row.score = score
        s.add(row)
        s.commit()
        return row


def test_reject_below_skips_whole_groups(engine, make_clip):
    solo_low = _make_scored(engine, make_clip, 40, status="proposed", rank=1)
    primary_low = _make_scored(engine, make_clip, 40, status="proposed", rank=2)
    version_low = _make_scored(engine, make_clip, 40, status="proposed", rank=3, aspect="16:9", version_of=primary_low.id)
    primary_with_rendered = _make_scored(engine, make_clip, 40, status="proposed", rank=4)
    _make_scored(engine, make_clip, 80, status="rendered", rank=5, aspect="16:9", version_of=primary_with_rendered.id)
    solo_high = _make_scored(engine, make_clip, 90, status="proposed", rank=6)

    assert reject_below(engine, 60) == RejectBelowResult(rejected=1, skipped=3)
    assert get_clip(engine, solo_low.id).status == "rejected"
    assert get_clip(engine, primary_low.id).status == "proposed"
    assert get_clip(engine, version_low.id).status == "proposed"
    assert get_clip(engine, primary_with_rendered.id).status == "proposed"
    assert get_clip(engine, solo_high.id).status == "proposed"


def test_reject_below_counts_only_its_project(engine, ready_project, make_clip):
    p1, _ = ready_project
    with Session(engine) as s:
        p2 = Project(status="ready")
        s.add(p2)
        s.flush()
        p2_primary = Clip(project_id=p2.id, origin="ai", rank=1, score=40, status="proposed")
        s.add(p2_primary)
        s.flush()
        s.add(Clip(project_id=p2.id, origin="ai", rank=2, score=40, aspect="16:9",
                   status="proposed", version_of=p2_primary.id))
        s.commit()

    _make_scored(engine, make_clip, 40, status="proposed", rank=1)
    p1_primary = _make_scored(engine, make_clip, 40, status="proposed", rank=2)
    _make_scored(engine, make_clip, 40, status="proposed", rank=3, aspect="16:9", version_of=p1_primary.id)

    assert reject_below(engine, 60, project_id=p1.id) == RejectBelowResult(rejected=1, skipped=2)

