"""Historical per-stage rate estimation from completed YouTube projects."""
from __future__ import annotations

import math
import statistics
from collections import defaultdict
from dataclasses import dataclass

from sqlmodel import Session, select

from app.db.tables import Project
from app.pipeline.ingest import resolution_class

# perkiraan dari uji nyata 2026-11-27 (i7-1355U, tanpa GPU)
DOWNLOAD_SEC_PER_HOUR = 120.0
ENCODE_FACTOR = 0.35
WHISPER_FACTOR = 0.85
# turbo dikalibrasi ulang 2026-12-09 dari project nyata (128 dtk/menit video, i7-1355U)
WHISPER_FACTORS = {"small": 0.85, "medium": 1.0, "large-v3-turbo": 2.1}
CHAT_SEC_PER_HOUR = 50.0
LLM_SEC_PER_WINDOW = 480.0
LLM_WINDOW_SEC = 300.0
LLM_SEC_PER_CLIP = 25.0
TRANSLATE_SEC_PER_MIN = 190.0  # kalibrasi uji nyata 2026-11-28 (i7-1355U tanpa GPU, qwen3:4b)

STAGE_KEYS = ("ingest", "audio", "transcribe", "translate", "signals", "moments", "prepare")
RESOLUTION_SCALED_STAGES = ("ingest", "prepare")
MIN_SAMPLES = 3
PREPARE_SEC_PER_MIN = 30.0


def resolution_factor(height: int) -> float:
    """Linear scaling factor relative to 1080p, clamped to [0.6, 2.5]."""
    return min(2.5, max(0.6, height / 1080.0))


def base_height(group: str) -> int:
    """Reference height at which legacy formula constants were calibrated."""
    return 720 if group == "potongan" else 1080


def whisper_factor(model: str) -> float:
    """Transcription time per second of video for `model`; unknown models get the turbo factor."""
    return WHISPER_FACTORS.get((model or "").strip().lower(), WHISPER_FACTORS["large-v3-turbo"])


@dataclass(frozen=True)
class StageRate:
    """Rate metadata for one stage, group, and optional Whisper model."""

    stage: str
    group: str
    model: str | None
    sec_per_min: float
    fixed_sec: float
    samples: int
    source: str
    per_height: int | None = None

    def to_dict(self) -> dict:
        return {
            "stage": self.stage,
            "group": self.group,
            "model": self.model,
            "sec_per_min": round(self.sec_per_min, 1),
            "fixed_sec": round(self.fixed_sec, 1),
            "samples": self.samples,
            "source": self.source,
            "per_height": self.per_height,
        }


def processed_minutes(duration_sec: float | None, ranges: list | None) -> float:
    """Return processed minutes from `ranges` if non-empty, else `duration_sec / 60`; 0.0 if invalid."""
    if ranges:
        if not isinstance(ranges, list):
            return 0.0
        total = 0.0
        for item in ranges:
            if not isinstance(item, (list, tuple)) or len(item) != 2:
                return 0.0
            start, end = item
            if (
                isinstance(start, bool)
                or isinstance(end, bool)
                or not isinstance(start, (int, float))
                or not isinstance(end, (int, float))
                or not math.isfinite(start)
                or not math.isfinite(end)
                or end <= start
            ):
                return 0.0
            total += float(end) - float(start)
        return total / 60.0 if total > 0 else 0.0
    if (
        duration_sec is None
        or isinstance(duration_sec, bool)
        or not isinstance(duration_sec, (int, float))
        or not math.isfinite(duration_sec)
        or duration_sec <= 0
    ):
        return 0.0
    return float(duration_sec) / 60.0


def group_of(ranges: list | None) -> str:
    """Return 'potongan' when ranges are present, otherwise 'utuh'."""
    return "potongan" if ranges else "utuh"


def _valid_sec(val: object) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val) or val < 0:
        return None
    return float(val)


def _collect_samples(session: Session) -> tuple[dict[tuple[str, str, str | None], list[float]], set[str]]:
    rows = session.exec(
        select(Project).where(
            Project.source_type == "youtube",
            Project.last_completed_stage == "prepare",
        )
    ).all()
    samples: dict[tuple[str, str, str | None], list[float]] = defaultdict(list)
    seen_models: set[str] = set()
    for p in rows:
        if not isinstance(p.stage_timings, dict) or not p.stage_timings:
            continue
        mins = processed_minutes(p.duration_sec, p.ranges)
        if mins <= 0:
            continue
        grp = group_of(p.ranges)
        if p.source_height is not None and p.source_height > 0:
            h_project = resolution_class(p.source_width, p.source_height)
        elif p.download_max_height is not None and p.download_max_height > 0:
            h_project = p.download_max_height
        else:
            h_project = base_height(grp)
        factor = resolution_factor(h_project)
        timings = p.stage_timings

        for stg in ("ingest", "audio", "prepare"):
            sec = _valid_sec(timings.get(stg))
            if sec is not None:
                val = sec / mins
                if stg in RESOLUTION_SCALED_STAGES:
                    val /= factor
                samples[(stg, grp, None)].append(val)

        if p.transcript_source == "whisper":
            sec = _valid_sec(timings.get("transcribe"))
            model = (p.whisper_model or "").strip().lower()
            if sec is not None and model:
                samples[("transcribe", grp, model)].append(sec / mins)
                seen_models.add(model)

        if p.moment_source == "ollama":
            tr_sec = _valid_sec(timings.get("translate"))
            if tr_sec is not None and tr_sec > 1.0:
                samples[("translate", grp, None)].append(tr_sec / mins)
            m_sec = _valid_sec(timings.get("moments"))
            if m_sec is not None:
                samples[("moments", grp, None)].append(m_sec / mins)

        if isinstance(p.signals_available, dict) and p.signals_available.get("live_chat"):
            sg_sec = _valid_sec(timings.get("signals"))
            if sg_sec is not None:
                samples[("signals", grp, None)].append(sg_sec / mins)

    return samples, seen_models


def _formula_rate(stage: str, group: str, model: str | None, max_clips: int) -> tuple[float, float]:
    if stage == "ingest":
        sec_per_min = DOWNLOAD_SEC_PER_HOUR / 60.0
        if group == "potongan":
            sec_per_min += ENCODE_FACTOR * 60.0
        return sec_per_min / resolution_factor(base_height(group)), 0.0
    if stage == "audio":
        return 0.0, 0.0
    if stage == "transcribe":
        return whisper_factor(model or "") * 60.0, 0.0
    if stage == "translate":
        return TRANSLATE_SEC_PER_MIN, 0.0
    if stage == "signals":
        return CHAT_SEC_PER_HOUR / 60.0, 0.0
    if stage == "moments":
        return LLM_SEC_PER_WINDOW / LLM_WINDOW_SEC * 60.0, float(max_clips) * LLM_SEC_PER_CLIP
    if stage == "prepare":
        return PREPARE_SEC_PER_MIN / resolution_factor(base_height(group)), 0.0
    return 0.0, 0.0


def _build_rate(
    samples: dict[tuple[str, str, str | None], list[float]],
    stage: str,
    group: str,
    model: str | None,
    max_clips: int,
) -> StageRate:
    per_height = 1080 if stage in RESOLUTION_SCALED_STAGES else None
    vals = samples.get((stage, group, model), [])
    if len(vals) >= MIN_SAMPLES:
        return StageRate(
            stage=stage,
            group=group,
            model=model,
            sec_per_min=statistics.median(vals),
            fixed_sec=0.0,
            samples=len(vals),
            source="history",
            per_height=per_height,
        )
    sec_per_min, fixed_sec = _formula_rate(stage, group, model, max_clips)
    return StageRate(
        stage=stage,
        group=group,
        model=model,
        sec_per_min=sec_per_min,
        fixed_sec=fixed_sec,
        samples=len(vals),
        source="formula",
        per_height=per_height,
    )


def stage_rates(session: Session, *, max_clips: int) -> list[StageRate]:
    """Return stage rates for both 'utuh' and 'potongan' groups in canonical stage order."""
    samples, seen_models = _collect_samples(session)
    extra_models = sorted(m for m in seen_models if m not in WHISPER_FACTORS)
    models = list(WHISPER_FACTORS.keys()) + extra_models

    rates: list[StageRate] = []
    for grp in ("utuh", "potongan"):
        for stg in STAGE_KEYS:
            if stg == "transcribe":
                for model in models:
                    rates.append(_build_rate(samples, stg, grp, model, max_clips))
            else:
                rates.append(_build_rate(samples, stg, grp, None, max_clips))
    return rates


def estimate_seconds(
    session: Session,
    *,
    minutes: float,
    group: str,
    whisper_model: str | None,
    translate: bool,
    signals: bool,
    moments_ollama: bool,
    max_clips: int,
    height: int | None = None,
) -> tuple[dict[str, float], list[StageRate]]:
    """Estimate seconds per stage and return the rate basis for stages with >0 seconds."""
    samples, _ = _collect_samples(session)
    factor = resolution_factor(height if height is not None and height > 0 else base_height(group))
    active = {
        "ingest": True,
        "audio": True,
        "transcribe": whisper_model is not None,
        "translate": translate,
        "signals": signals,
        "moments": moments_ollama,
        "prepare": True,
    }
    secs: dict[str, float] = {}
    basis: list[StageRate] = []
    for stg in STAGE_KEYS:
        if not active[stg]:
            secs[stg] = 0.0
            continue
        model = (whisper_model or "").strip().lower() if stg == "transcribe" else None
        rate = _build_rate(samples, stg, group, model, max_clips)
        scale = factor if stg in RESOLUTION_SCALED_STAGES else 1.0
        sec = rate.sec_per_min * minutes * scale + rate.fixed_sec
        secs[stg] = sec
        if sec > 0:
            basis.append(rate)
    return secs, basis
