"""FFmpeg filtergraph helpers for area cuts inside a shorter picture canvas and the V25c backdrop layer."""
from __future__ import annotations

from typing import TYPE_CHECKING

from app.domain.framing import AreaCut, even
from app.pipeline.render import escape_filter_path

if TYPE_CHECKING:
    from app.pipeline.render_v2 import RenderSpec

FAST_BLUR_DIVISOR = 4


def blur_background_chain(width: int, height: int, *, sar: str, fast_blur: bool) -> str:
    """Scaled blurred background filling ``width`` x ``height``."""
    if fast_blur:
        blur_w, blur_h = even(width / FAST_BLUR_DIVISOR), even(height / FAST_BLUR_DIVISOR)
        return (
            f"scale={blur_w}:{blur_h}:force_original_aspect_ratio=increase,"
            f"crop={blur_w}:{blur_h},boxblur=5:2,scale={width}:{height}{sar}"
        )
    return (
        f"scale={width}:{height}:force_original_aspect_ratio=increase,"
        f"crop={width}:{height},boxblur=20:2{sar}"
    )


def cut_chain(cut: AreaCut, out_w: int, out_h: int, uid: str, *, fast_blur: bool) -> str:
    """Crop ``cut.crop``, scale into ``cut.box``, and pad narrow cuts with a blurred copy of the same crop."""
    crop, box = cut.crop, cut.box
    crop_part = f"crop={crop.w}:{crop.h}:{crop.x}:{crop.y}"
    if box.x == 0 and box.y == 0 and box.w == out_w and box.h == out_h:
        return f"{crop_part},scale={out_w}:{out_h},setsar=1"
    bg_chain = blur_background_chain(out_w, out_h, sar=",setsar=1", fast_blur=fast_blur)
    return (
        f"{crop_part},split[bg{uid}][fg{uid}];"
        f"[bg{uid}]{bg_chain}[bgb{uid}];"
        f"[fg{uid}]scale={box.w}:{box.h},setsar=1[fgs{uid}];"
        f"[bgb{uid}][fgs{uid}]overlay={box.x}:{box.y}"
    )


def backdrop_filters(spec: "RenderSpec", in_label: str) -> tuple[list[str], str]:
    """Pad the picture area down below the panel (when ``top > 0``) and burn ``panel.ass`` above it."""
    if spec.backdrop is None:
        return [], in_label
    parts: list[str] = []
    cur = in_label
    if spec.backdrop.top > 0:
        parts.append(f"[{cur}]pad={spec.canvas.width}:{spec.canvas.height}:0:{spec.backdrop.top}[vpad]")
        cur = "vpad"
    parts.append(
        f"[{cur}]ass=filename={escape_filter_path(spec.backdrop.ass_path)}:"
        f"fontsdir={escape_filter_path(spec.fonts_dir)}[vbd]"
    )
    return parts, "vbd"
