"""Automatic top-corner stacking order for logo, source label, and person name (V25c)."""
from dataclasses import dataclass

from app.domain.canvas import Canvas
from app.domain.source_label import TABLE as SOURCE_LABEL_TABLE
from app.domain.title_panel import NAME_TABLE
from app.pipeline.text_box import BoxRect

LOGO_MARGIN_PX = 48
GAP_PX: float = float(NAME_TABLE["gap_px"])
NAME_MARGIN_PCT: float = float(NAME_TABLE["margin_pct"])
MIN_SOURCE_MARGIN_PCT: float = float(SOURCE_LABEL_TABLE["min_margin_pct"])


@dataclass(frozen=True)
class CornerInput:
    canvas: Canvas
    panel_height: int
    has_names: bool
    title_bottom: float | None
    source_size: tuple[float, float] | None
    logo_anchor: str | None
    logo_height: float


@dataclass(frozen=True)
class CornerPlaces:
    logo_top: int
    source: tuple[float, float] | None
    first_name_min_y: float


def corner_places(info: CornerInput) -> CornerPlaces:
    """Resolve ``logo_top``, optional automatic source position, and top-most person-name floor."""
    if info.panel_height == 0 and not info.has_names:
        return CornerPlaces(logo_top=0, source=None, first_name_min_y=0.0)

    canvas = info.canvas
    logo_top = info.panel_height
    area_h = canvas.height - info.panel_height
    safe = canvas.safe_area_pct

    left_logo_bottom = (
        logo_top + LOGO_MARGIN_PX + info.logo_height
        if info.logo_anchor == "top-left" and info.logo_height > 0
        else None
    )
    right_logo_bottom = (
        logo_top + LOGO_MARGIN_PX + info.logo_height
        if info.logo_anchor == "top-right" and info.logo_height > 0
        else None
    )

    source_pos: tuple[float, float] | None = None
    left_source_bottom: float | None = None
    if info.source_size is not None:
        src_w, src_h = info.source_size
        if info.panel_height > 0:
            right_margin = canvas.width * max(safe.right, MIN_SOURCE_MARGIN_PCT) / 100.0
            src_x = max(0.0, canvas.width - right_margin - src_w)
            src_y = info.panel_height + area_h * NAME_MARGIN_PCT / 100.0
            if right_logo_bottom is not None:
                src_y = max(src_y, right_logo_bottom + GAP_PX)
            source_pos = (src_x, src_y)
        else:
            left_margin = canvas.width * max(safe.left, MIN_SOURCE_MARGIN_PCT) / 100.0
            src_y = canvas.height * safe.top / 100.0
            if left_logo_bottom is not None:
                src_y = max(src_y, left_logo_bottom + GAP_PX)
            source_pos = (left_margin, src_y)
            left_source_bottom = src_y + src_h

    first_name_min_y = info.panel_height + area_h * NAME_MARGIN_PCT / 100.0
    if left_logo_bottom is not None:
        first_name_min_y = max(first_name_min_y, left_logo_bottom + GAP_PX)
    if left_source_bottom is not None:
        first_name_min_y = max(first_name_min_y, left_source_bottom + GAP_PX)
    if info.panel_height == 0 and info.title_bottom is not None:
        first_name_min_y = max(first_name_min_y, info.title_bottom + GAP_PX)
    return CornerPlaces(logo_top=logo_top, source=source_pos, first_name_min_y=first_name_min_y)


def name_floor(places: CornerPlaces, source_size: tuple[float, float] | None, labels: list[BoxRect]) -> float:
    """Top of the top-most names: below the automatic source label when any of ``labels`` would meet it.

    One floor serves the whole clip, so that names do not jump between parts.
    """
    floor = places.first_name_min_y
    if places.source is None or source_size is None:
        return floor
    src_x, src_y = places.source
    src_w, src_h = source_size
    meets_source = any(
        rect.x < src_x + src_w + GAP_PX
        and rect.x + rect.w + GAP_PX > src_x
        and rect.y < src_y + src_h + GAP_PX
        and rect.y + rect.h + GAP_PX > src_y
        for rect in labels
    )
    return max(floor, src_y + src_h + GAP_PX) if meets_source else floor
