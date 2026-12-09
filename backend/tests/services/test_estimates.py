"""Tests for historical per-stage rate estimation service."""
import pytest
from sqlmodel import Session

from app.db.tables import Project
from app.services.estimates import (
    MIN_SAMPLES,
    PREPARE_SEC_PER_MIN,
    STAGE_KEYS,
    StageRate,
    estimate_seconds,
    group_of,
    processed_minutes,
    stage_rates,
)


def _add(
    engine,
    *,
    duration: float | None = 1200.0,
    ranges: list | None = None,
    timings: dict | None = None,
    transcript_source: str = "whisper",
    whisper_model: str = "small",
    moment_source: str = "ollama",
    live_chat: bool = False,
    source_type: str = "youtube",
    last_stage: str | None = "prepare",
) -> Project:
    p = Project(
        source_type=source_type,
        duration_sec=duration,
        ranges=ranges,
        stage_timings=timings if timings is not None else {"ingest": 60.0, "prepare": 500.0},
        transcript_source=transcript_source,
        whisper_model=whisper_model,
        moment_source=moment_source,
        signals_available={"live_chat": live_chat},
        last_completed_stage=last_stage,
        status="ready",
    )
    with Session(engine) as s:
        s.add(p)
        s.commit()
        s.refresh(p)
        return p


def test_processed_minutes_and_group():
    assert processed_minutes(1200.0, None) == 20.0
    assert processed_minutes(1200.0, [[0, 60], [120, 240]]) == 3.0
    assert processed_minutes(None, None) == 0.0
    assert processed_minutes(1200.0, [["x", 5]]) == 0.0
    assert processed_minutes(0.0, None) == 0.0
    assert group_of(None) == "utuh"
    assert group_of([]) == "utuh"
    assert group_of([[0, 60]]) == "potongan"


def test_history_median_used_with_three_samples(engine):
    # moments 20 menit: 1200, 1600, 2000 detik -> laju 60, 80, 100 -> median 80
    for m_sec in (1200.0, 1600.0, 2000.0):
        _add(engine, duration=1200.0, timings={"ingest": 80.0, "audio": 4.0, "transcribe": 560.0, "moments": m_sec, "prepare": 540.0})
    with Session(engine) as s:
        secs, basis = estimate_seconds(
            s,
            minutes=10.0,
            group="utuh",
            whisper_model="small",
            translate=False,
            signals=False,
            moments_ollama=True,
            max_clips=8,
        )
    assert secs["moments"] == pytest.approx(800.0)
    m = next(r for r in basis if r.stage == "moments")
    assert (m.source, m.samples, m.fixed_sec) == ("history", 3, 0.0)
    assert m.to_dict()["sec_per_min"] == 80.0


def test_two_samples_fall_back_to_formula_with_fixed_clip_cost(engine):
    for m_sec in (1200.0, 1600.0):
        _add(engine, duration=1200.0, timings={"moments": m_sec})
    with Session(engine) as s:
        _, basis = estimate_seconds(
            s,
            minutes=10.0,
            group="utuh",
            whisper_model="small",
            translate=False,
            signals=False,
            moments_ollama=True,
            max_clips=8,
        )
    m = next(r for r in basis if r.stage == "moments")
    assert m.source == "formula"
    assert m.samples == 2
    assert m.sec_per_min == pytest.approx(96.0)
    assert m.fixed_sec == pytest.approx(200.0)


def test_groups_are_separate(engine):
    for m_sec in (1200.0, 1600.0, 2000.0):  # 20 min -> 60, 80, 100 -> median 80
        _add(engine, duration=1200.0, ranges=None, timings={"moments": m_sec})
    for m_sec in (400.0, 600.0, 800.0):  # 2 min -> 200, 300, 400 -> median 300
        _add(engine, duration=1200.0, ranges=[[0, 120]], timings={"moments": m_sec})

    with Session(engine) as s:
        secs_u, _ = estimate_seconds(
            s, minutes=10.0, group="utuh", whisper_model=None, translate=False, signals=False, moments_ollama=True, max_clips=8
        )
        secs_p, _ = estimate_seconds(
            s, minutes=10.0, group="potongan", whisper_model=None, translate=False, signals=False, moments_ollama=True, max_clips=8
        )
    assert secs_u["moments"] == pytest.approx(800.0)
    assert secs_p["moments"] == pytest.approx(3000.0)


def test_transcribe_split_by_model_and_whisper_only(engine):
    for _ in range(3):
        _add(engine, duration=600.0, transcript_source="whisper", whisper_model="small", timings={"transcribe": 300.0})
    _add(engine, duration=600.0, transcript_source="whisper", whisper_model="large-v3-turbo", timings={"transcribe": 1000.0})
    for _ in range(3):
        _add(engine, duration=600.0, transcript_source="youtube_manual", whisper_model="small", timings={"transcribe": 10.0})

    with Session(engine) as s:
        _, basis_small = estimate_seconds(
            s, minutes=10.0, group="utuh", whisper_model="small", translate=False, signals=False, moments_ollama=False, max_clips=8
        )
        _, basis_turbo = estimate_seconds(
            s, minutes=10.0, group="utuh", whisper_model="large-v3-turbo", translate=False, signals=False, moments_ollama=False, max_clips=8
        )
    t_small = next(r for r in basis_small if r.stage == "transcribe")
    assert (t_small.source, t_small.samples, t_small.sec_per_min) == ("history", 3, 30.0)

    t_turbo = next(r for r in basis_turbo if r.stage == "transcribe")
    assert t_turbo.source == "formula"
    assert t_turbo.samples == 1
    assert t_turbo.sec_per_min == pytest.approx(126.0)


def test_moments_only_ollama_and_uploads_and_unfinished_skipped(engine):
    for _ in range(3):
        _add(engine, moment_source="claude_manual", timings={"moments": 100.0})
        _add(engine, source_type="upload", timings={"ingest": 1.0, "moments": 100.0})
        _add(engine, last_stage="moments", timings={"moments": 100.0})
        _add(engine, duration=None, timings={"moments": 100.0})

    with Session(engine) as s:
        _, basis = estimate_seconds(
            s, minutes=10.0, group="utuh", whisper_model=None, translate=False, signals=False, moments_ollama=True, max_clips=8
        )
    assert all(r.source == "formula" and r.samples == 0 for r in basis)


def test_inapplicable_stages_are_zero_and_absent_from_basis(engine):
    with Session(engine) as s:
        secs, basis = estimate_seconds(
            s,
            minutes=10.0,
            group="utuh",
            whisper_model=None,
            translate=False,
            signals=False,
            moments_ollama=False,
            max_clips=8,
        )
    assert secs["transcribe"] == 0
    assert secs["translate"] == 0
    assert secs["signals"] == 0
    assert secs["moments"] == 0
    assert secs["prepare"] == pytest.approx(10.0 * PREPARE_SEC_PER_MIN)
    assert {r.stage for r in basis} == {"ingest", "prepare"}
    assert [r.stage for r in basis] == ["ingest", "prepare"]


def test_translate_and_signals_filters(engine):
    # translate only counts when moment_source == ollama and translate sec > 1
    _add(engine, duration=600.0, moment_source="ollama", timings={"translate": 0.5}, live_chat=False)
    for _ in range(2):
        _add(engine, duration=600.0, moment_source="ollama", timings={"translate": 1000.0, "signals": 1000.0}, live_chat=True)
    _add(engine, duration=600.0, moment_source="claude_manual", timings={"translate": 1000.0, "signals": 1000.0}, live_chat=True)

    with Session(engine) as s:
        _, basis = estimate_seconds(
            s, minutes=10.0, group="utuh", whisper_model=None, translate=True, signals=True, moments_ollama=False, max_clips=8
        )
    tr = next(r for r in basis if r.stage == "translate")
    sg = next(r for r in basis if r.stage == "signals")
    assert (tr.source, tr.samples) == ("formula", 2)
    assert (sg.source, sg.samples) == ("history", 3)
    assert sg.sec_per_min == pytest.approx(100.0)


def test_stage_rates_lists_both_groups_and_known_models(engine):
    _add(engine, duration=600.0, whisper_model="base", timings={"transcribe": 120.0})
    with Session(engine) as s:
        rates = stage_rates(s, max_clips=8)
    assert rates[0].group == "utuh" and rates[-1].group == "potongan"
    utuh_models = [r.model for r in rates if r.stage == "transcribe" and r.group == "utuh"]
    assert utuh_models[:3] == ["small", "medium", "large-v3-turbo"]
    assert "base" in utuh_models
    assert MIN_SAMPLES == 3
    assert len(STAGE_KEYS) == 7
    assert isinstance(rates[0], StageRate)
