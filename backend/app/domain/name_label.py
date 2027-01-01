"""Person name label box sizing, clamping inside its picture region, and merged timeline spans (V25c)."""
import math
from dataclasses import dataclass
from typing import Any

from app.domain.canvas import Canvas
from app.domain.framing import split_part_sizes
from app.domain.person_name import PersonName
from app.domain.shapes import _round_half_up
from app.domain.title_panel import NAME_TABLE, TITLE_PANEL_LOOKS
from app.pipeline.caption_layout import line_height, text_width
from app.pipeline.subtitles import sanitize_ass_text
from app.pipeline.text_box import BoxRect

ROLE_SIZE_RATIO: float = float(NAME_TABLE["role_size_ratio"])
ROW_STEP_RATIO: float = float(NAME_TABLE["row_step_ratio"])
MARGIN_PCT: float = float(NAME_TABLE["margin_pct"])
_LINE_WIDTH_RATIO = 0.16
_PAD_H_RATIO = 0.34
_PILL_PAD_H_RATIO = 0.5
_PAD_V_RATIO = 0.16
_JOIN_EPS_S = 1e-3


@dataclass(frozen=True)
class NameLabelMetrics:
    size: int
    role_size: int
    row_step: float
    pad_h: int
    pad_v: int
    line_w: int
    name_cy_rel: float
    role_cy_rel: float
    width: float
    height: float


@dataclass(frozen=True)
class NameLabelLayout:
    size: int
    role_size: int
    rect: BoxRect
    pad_h: int
    pad_v: int


@dataclass(frozen=True)
class NameSpan:
    start: float
    end: float
    person: PersonName
    region: BoxRect
    is_first: bool


def measure_name_label(name: str, role: str, style: dict[str, Any], size: int) -> NameLabelMetrics:
    """Measure one label at font ``size`` so drawing and layout agree on every edge."""
    look_cfg = TITLE_PANEL_LOOKS[style["look"]]["name_label"]
    family = str(style["font_family"])
    has_bg = style.get("background") is not None
    line_w = _round_half_up(size * _LINE_WIDTH_RATIO) if look_cfg["line"] else 0
    pad_h = _round_half_up(size * (_PILL_PAD_H_RATIO if int(look_cfg["radius"]) > 0 else _PAD_H_RATIO))
    pad_v = _round_half_up(size * _PAD_V_RATIO) if has_bg else 0
    role_size = max(1, _round_half_up(size * ROLE_SIZE_RATIO))
    row_step = size * ROW_STEP_RATIO

    name_lh = line_height(family, size)
    role_lh = line_height(family, role_size) if role else 0.0
    name_w = text_width(name, family, size)
    role_w = text_width(role, family, role_size) if role else 0.0
    name_cy_rel = pad_v + name_lh / 2.0
    role_cy_rel = name_cy_rel + row_step
    height = (role_cy_rel + role_lh / 2.0 + pad_v) if role else (name_lh + 2 * pad_v)
    width = line_w + 2 * pad_h + max(name_w, role_w)
    return NameLabelMetrics(
        size=size,
        role_size=role_size,
        row_step=row_step,
        pad_h=pad_h,
        pad_v=pad_v,
        line_w=line_w,
        name_cy_rel=name_cy_rel,
        role_cy_rel=role_cy_rel,
        width=width,
        height=height,
    )


def name_label_layout(person: PersonName, style: dict[str, Any], region: BoxRect, min_y: float) -> NameLabelLayout:
    """Compute fitted font sizes and clamped label box inside ``region``."""
    clean_name = sanitize_ass_text(person.name).strip()
    clean_role = sanitize_ass_text(person.role).strip()
    margin_x = region.w * MARGIN_PCT / 100.0
    margin_y = region.h * MARGIN_PCT / 100.0
    avail_w = max(1.0, region.w - 2.0 * margin_x)
    base_size = int(style["size"])
    metrics = measure_name_label(clean_name, clean_role, style, base_size)
    if metrics.width > avail_w and metrics.width > 0:
        fitted = max(1, math.floor(base_size * avail_w / metrics.width))
        metrics = measure_name_label(clean_name, clean_role, style, fitted)

    raw_x = region.x + margin_x if style.get("x") is None else region.x + float(style["x"]) * region.w
    raw_y = max(region.y + margin_y, min_y) if style.get("y") is None else region.y + float(style["y"]) * region.h
    clamped_x = min(max(region.x, raw_x), max(region.x, region.x + region.w - metrics.width))
    clamped_y = min(max(region.y, raw_y), max(region.y, region.y + region.h - metrics.height))
    rect = BoxRect(x=clamped_x, y=clamped_y, w=metrics.width, h=metrics.height)
    return NameLabelLayout(size=metrics.size, role_size=metrics.role_size, rect=rect, pad_h=metrics.pad_h, pad_v=metrics.pad_v)


def _split_part_rects(count: int, area: Canvas, top: float) -> list[BoxRect]:
    sizes = split_part_sizes(count, area)
    rects: list[BoxRect] = []
    cursor = 0.0
    for part_w, part_h in sizes:
        if area.is_wide:
            rects.append(BoxRect(x=cursor, y=top, w=float(part_w), h=float(part_h)))
            cursor += part_w
        else:
            rects.append(BoxRect(x=0.0, y=top + cursor, w=float(part_w), h=float(part_h)))
            cursor += part_h
    return rects


def _append_merged(out: list[NameSpan], span: NameSpan) -> None:
    if out:
        prev = out[-1]
        same_person = prev.person.name == span.person.name and prev.person.role == span.person.role
        if same_person and prev.region == span.region and prev.is_first == span.is_first and abs(prev.end - span.start) <= _JOIN_EPS_S:
            out[-1] = NameSpan(start=prev.start, end=span.end, person=prev.person, region=prev.region, is_first=prev.is_first)
            return
    out.append(span)


def named_spans(segments: list[dict[str, Any]], canvas: Canvas, area: Canvas) -> list[NameSpan]:
    """Collect active person-name spans across ``segments`` in full-canvas coordinates, merging adjacent repeats."""
    top = float(canvas.height - area.height)
    full_region = BoxRect(x=0.0, y=top, w=float(area.width), h=float(area.height))
    raw_spans: list[NameSpan] = []
    for seg in sorted((s for s in segments if isinstance(s, dict)), key=lambda s: (float(s["start"]), float(s["end"]))):
        start, end = float(seg["start"]), float(seg["end"])
        if end <= start:
            continue
        if seg.get("layout") == "people_split":
            people = (seg.get("params") or {}).get("people") or []
            rects = _split_part_rects(len(people), area, top)
            for person_raw, rect in zip(people, rects):
                if isinstance(person_raw, dict) and isinstance(person_raw.get("name"), str) and person_raw["name"].strip():
                    person = PersonName(name=person_raw["name"], role=str(person_raw.get("role") or ""))
                    raw_spans.append(NameSpan(start=start, end=end, person=person, region=rect, is_first=rect.y == top))
        else:
            person_raw = seg.get("person")
            if isinstance(person_raw, dict) and isinstance(person_raw.get("name"), str) and person_raw["name"].strip():
                person = PersonName(name=person_raw["name"], role=str(person_raw.get("role") or ""))
                raw_spans.append(NameSpan(start=start, end=end, person=person, region=full_region, is_first=True))

    # Merge per region so simultaneous wide-split speakers merge cleanly across consecutive identical parts.
    merged_by_region: dict[tuple[BoxRect, bool, str, str], list[NameSpan]] = {}
    ordered_keys: list[tuple[BoxRect, bool, str, str]] = []
    for span in raw_spans:
        key = (span.region, span.is_first, span.person.name, span.person.role)
        if key not in merged_by_region:
            merged_by_region[key] = []
            ordered_keys.append(key)
        _append_merged(merged_by_region[key], span)
    out = [span for key in ordered_keys for span in merged_by_region[key]]
    out.sort(key=lambda s: (s.start, s.region.y, s.region.x))
    return out
