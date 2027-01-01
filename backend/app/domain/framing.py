"""Where the source picture lands on a clip's canvas: crop windows and fitted boxes, in whole pixels.

The editor computes the same numbers; ``shared/canvas_cases.json`` keeps both sides equal.
"""
from dataclasses import dataclass

from app.domain.canvas import NARROW_FOCUS_Y, NARROW_TOLERANCE, Canvas


@dataclass(frozen=True)
class PixelRect:
    """Size and top-left corner; a fitted picture larger than the canvas has a negative corner."""

    w: int
    h: int
    x: int
    y: int


@dataclass(frozen=True)
class AreaCut:
    """Source crop window and its placed box inside a shorter picture area below a title panel."""

    crop: PixelRect
    box: PixelRect


def even(value: float) -> int:
    """Nearest even size of at least 2, as 4:2:0 video requires."""
    return max(2, int(round(value / 2) * 2))


def max_even(limit: int) -> int:
    """Largest even size that fits in ``limit``."""
    return max(2, (limit // 2) * 2)


def preview_size(canvas: Canvas) -> tuple[int, int]:
    """Half the canvas, in the even sizes the encoder needs."""
    return even(canvas.width / 2), even(canvas.height / 2)


def clamp_pos(value: int, max_offset: int) -> int:
    return max(0, min(value, max(0, max_offset)))


def _window_size(src_w: int, src_h: int, out_w: int, out_h: int, zoom: float) -> tuple[int, int]:
    """Largest even window of the output's shape that fits in the source, divided by ``zoom``."""
    out_ratio = out_w / out_h
    if src_w * out_h >= src_h * out_w:
        base_w, base_h = src_h * out_ratio, float(src_h)
    else:
        base_w, base_h = float(src_w), src_w / out_ratio
    return min(even(base_w / zoom), max_even(src_w)), min(even(base_h / zoom), max_even(src_h))


def crop_window(
    src_w: int,
    src_h: int,
    out_w: int,
    out_h: int,
    x: float,
    zoom: float,
    focus_y: float | None = None,
) -> PixelRect:
    """Part of the source that fills ``out_w`` x ``out_h``, centred on ``x``.

    ``focus_y`` places the window in the spare height (0 = top of the source). Unset, a source narrower than the
    output keeps more of its top, where heads are; spare height that only comes from zoom is split evenly.
    """
    narrow = src_w / src_h < out_w / out_h * (1 - NARROW_TOLERANCE)
    w, h = _window_size(src_w, src_h, out_w, out_h, zoom)
    focus = focus_y if focus_y is not None else (NARROW_FOCUS_Y if narrow else 0.5)
    return PixelRect(
        w,
        h,
        clamp_pos(round(x * src_w - w / 2), src_w - w),
        clamp_pos(round(focus * (src_h - h)), src_h - h),
    )


def centre_window(
    src_w: int, src_h: int, out_w: int, out_h: int, x: float, y: float, zoom: float
) -> PixelRect:
    """Part of the source that fills ``out_w`` x ``out_h`` with its middle at ``x``, ``y``, moved inside the source."""
    w, h = _window_size(src_w, src_h, out_w, out_h, zoom)
    return PixelRect(
        w,
        h,
        clamp_pos(round(x * src_w - w / 2), src_w - w),
        clamp_pos(round(y * src_h - h / 2), src_h - h),
    )


def fit_box(src_w: int, src_h: int, canvas: Canvas, y: float, scale: float) -> PixelRect:
    """Whole source contained in ``canvas`` at ``scale`` 1, shifted by ``y`` canvas heights.

    The shift stops at the canvas edges: a picture that fits is never cut, a taller one never leaves a gap.
    """
    ratio = min(canvas.width / src_w, canvas.height / src_h) * scale
    w, h = even(src_w * ratio), even(src_h * ratio)
    limit = abs(canvas.height - h) // 2
    shift = max(-limit, min(limit, round(y * canvas.height)))
    return PixelRect(w, h, (canvas.width - w) // 2, (canvas.height - h) // 2 + shift)


def split_first_size(split: float, total: int) -> int:
    """Even size of the first (top or left) part of a split canvas; the second part keeps at least 2 px."""
    return min(total - 2, even(round(split * total)))


def area_cut(window: PixelRect, bounds: PixelRect, out_w: int, out_h: int) -> AreaCut:
    """Widen ``window`` inside ``bounds`` so the picture keeps its vertical span in an ``out_w`` x ``out_h`` area."""
    max_w, max_h = max_even(bounds.w), max_even(bounds.h)
    crop_h = min(window.h if window.h % 2 == 0 else even(window.h), max_h)
    wanted_w = even(crop_h * out_w / out_h)
    crop_w = min(wanted_w, max_w)
    center_x = window.x + window.w / 2.0
    crop_x = bounds.x + clamp_pos(round(center_x - bounds.x - crop_w / 2.0), bounds.w - crop_w)
    crop_y = bounds.y + clamp_pos(window.y - bounds.y, bounds.h - crop_h)
    crop = PixelRect(crop_w, crop_h, crop_x, crop_y)
    if wanted_w <= max_w:
        return AreaCut(crop=crop, box=PixelRect(out_w, out_h, 0, 0))
    box_w = min(out_w, even(out_h * crop_w / crop_h))
    return AreaCut(crop=crop, box=PixelRect(box_w, out_h, (out_w - box_w) // 2, 0))


def split_part_sizes(count: int, canvas: Canvas) -> list[tuple[int, int]]:
    """Sizes of ``count`` equal parts, top to bottom or left to right; the last one takes the rounding difference."""
    total = canvas.width if canvas.is_wide else canvas.height
    side = even(total / count)
    lengths = [side] * (count - 1) + [total - side * (count - 1)]
    return [(length, canvas.height) if canvas.is_wide else (canvas.width, length) for length in lengths]
