"""Slow per-frame ffmpeg accuracy tests for V15e sticker keyframes (Task 4)."""
from __future__ import annotations

import math
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from app.domain.sticker_keyframes import sticker_state
from app.domain.video_effects import FPS
from app.pipeline.render_v2 import (
    PREVIEW_H,
    PREVIEW_W,
    PieceInput,
    PngOverlay,
    PreviewWindow,
    RenderSpec,
    SegmentSpec,
    build_render_command_v2,
    render_clip_v2,
)
from tests.pipeline.test_video_effects_slow import _iter_rgb_frames, _make_25fps_solid_source

pytestmark = pytest.mark.slow

BG_RGB = (20, 20, 20)
BG_HEX = "0x141414"


def _make_green_square_png(path: Path, size: int = 256) -> Path:
    img = Image.new("RGBA", (size, size), (0, 255, 0, 255))
    img.save(path)
    return path


def _measure_green_box(frame: np.ndarray, *, min_delta: float = 12.0, exp_alpha: float | None = None):
    """Measure center (cx, cy), size (w, h), and estimated alpha of a green square on dark BG."""
    # Use excess green channel minus background baseline (R/B stay near BG_RGB[0]).
    g = frame[:, :, 1].astype(np.float32)
    r = frame[:, :, 0].astype(np.float32)
    excess = g - np.maximum(r, BG_RGB[0])
    # Threshold relative to expected signal so semi-transparent edges aren't clipped away.
    if exp_alpha is not None:
        thresh = max(4.0, (255.0 - BG_RGB[1]) * exp_alpha * 0.45)
    else:
        thresh = min_delta
    mask = excess >= thresh
    if not mask.any():
        return None
    ys, xs = np.where(mask)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    cx = (x0 + x1 + 1) / 2.0
    cy = (y0 + y1 + 1) / 2.0
    w = float(x1 - x0 + 1)
    h = float(y1 - y0 + 1)
    # Sample interior region using mean and actual encoded BG pixel value (avoids uint8 median rounding & yuv420p BG shift).
    ix0 = x0 + max(1, int(w * 0.25))
    ix1 = max(ix0 + 1, x1 - max(1, int(w * 0.25)))
    iy0 = y0 + max(1, int(h * 0.25))
    iy1 = max(iy0 + 1, y1 - max(1, int(h * 0.25)))
    bg_g = float(np.mean(g[0:32, 0:32])) if y0 > 40 else float(BG_RGB[1])
    g_int = float(np.mean(g[iy0:iy1, ix0:ix1]))
    alpha = (g_int - bg_g) / (255.0 - bg_g)
    return cx, cy, w, h, alpha


def _kf_sticker_setup(tmp_path: Path):
    src = _make_25fps_solid_source(tmp_path / "src_25.mp4", 4.5, BG_HEX)
    png = _make_green_square_png(tmp_path / "stk.png", 256)
    kfs = (
        {"t": 0.0, "x": 0.25, "y": 0.35, "scale": 0.7, "opacity": 1.0, "ease": "linear"},
        {"t": 1.2, "x": 0.75, "y": 0.65, "scale": 1.4, "opacity": 0.4, "ease": "easeInOutSine"},
        {"t": 2.5, "x": 0.5, "y": 0.5, "scale": 0.9, "opacity": 0.9, "ease": "easeInOutSine"},
    )
    ov = PngOverlay(
        path=png,
        x=0.5,
        y=0.5,
        size=200,
        height=200,
        start=1.016,
        end=3.516,
        rotation=0.0,
        opacity=1.0,
        in_type="pop",
        out_type="fade",
        legacy=False,
        keyframes=kfs,
    )
    ov_dict = {
        "id": "stk1",
        "type": "sticker",
        "start": ov.start,
        "end": ov.end,
        "x": ov.x,
        "y": ov.y,
        "rotation": ov.rotation,
        "source": {"kind": "emoji", "emoji": "😀"},
        "style": {
            "size": ov.size,
            "opacity": ov.opacity,
            "animation": {"in": ov.in_type, "out": ov.out_type},
            "keyframes": list(kfs),
        },
    }
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 4.5, 1080, 1920, True)],
        segments=[SegmentSpec(0.0, 4.5, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        png_overlays=[ov],
    )
    return spec, ov_dict


def test_keyframe_sticker_per_frame(tmp_path: Path):
    spec, ov_dict = _kf_sticker_setup(tmp_path)
    out = render_clip_v2(spec, tmp_path / "full")

    checked = 0
    max_pos_err = 0.0
    max_size_err = 0.0
    max_alpha_err = 0.0

    for _idx, pts, frame in _iter_rgb_frames(out, 1080, 1920):
        if pts < ov_dict["start"] or pts >= ov_dict["end"]:
            continue
        exp = sticker_state(ov_dict, pts)
        if exp.opacity < 0.08 or exp.size_px < 16.0:
            continue
        measured = _measure_green_box(frame, exp_alpha=exp.opacity)
        assert measured is not None, f"Sticker missing at pts={pts:.6f} (exp={exp})"
        cx, cy, w, h, alpha = measured
        pos_err = max(abs(cx - exp.cx_px), abs(cy - exp.cy_px))
        size_err = max(abs(w - exp.size_px), abs(h - exp.size_px))
        alpha_err = abs(alpha - exp.opacity)
        max_pos_err = max(max_pos_err, pos_err)
        max_size_err = max(max_size_err, size_err)
        max_alpha_err = max(max_alpha_err, alpha_err)
        assert pos_err <= 1.5, f"pts={pts:.6f} pos_err={pos_err:.3f} got=({cx},{cy}) exp=({exp.cx_px},{exp.cy_px})"
        assert size_err <= 2.0, f"pts={pts:.6f} size_err={size_err:.3f} got=({w},{h}) exp={exp.size_px}"
        assert alpha_err <= 3.0 / 255.0 + 1e-4, (
            f"pts={pts:.6f} alpha_err={alpha_err * 255:.2f}/255 got={alpha:.4f} exp={exp.opacity:.4f}"
        )
        checked += 1

    assert checked >= 60, f"Expected >=60 frames checked, got {checked}"
    print(f"checked={checked} max_pos={max_pos_err:.3f}px max_size={max_size_err:.3f}px max_alpha={max_alpha_err*255:.2f}/255")


def test_keyframe_preview_window_matches_full(tmp_path: Path):
    spec, ov_dict = _kf_sticker_setup(tmp_path)
    out_full = render_clip_v2(spec, tmp_path / "full")
    # Window starts mid-segment off-grid (1.617 -> frame floor(48.51)=48 -> 1.600s)
    win = PreviewWindow(1.617, 3.617)
    out_prev = tmp_path / "prev.partial.mp4"
    subprocess.run(
        build_render_command_v2(spec, out_prev, window=win),
        check=True,
        timeout=60,
    )
    k_win_start = int(math.floor(win.start * FPS + 1e-6))

    full_by_frame: dict[int, tuple[float, float, float, float, float]] = {}
    for idx, pts, frame in _iter_rgb_frames(out_full, 1080, 1920):
        if k_win_start <= idx <= k_win_start + 55 and pts < ov_dict["end"]:
            exp = sticker_state(ov_dict, pts)
            if exp.opacity < 0.08:
                continue
            m = _measure_green_box(frame, exp_alpha=exp.opacity)
            if m is not None:
                full_by_frame[idx] = m

    scale_up = 1080.0 / PREVIEW_W
    checked = 0
    for idx, local_pts, frame in _iter_rgb_frames(out_prev, PREVIEW_W, PREVIEW_H):
        abs_idx = k_win_start + idx
        if abs_idx not in full_by_frame:
            continue
        abs_pts = abs_idx / FPS
        exp = sticker_state(ov_dict, abs_pts)
        m_prev = _measure_green_box(frame, exp_alpha=exp.opacity)
        assert m_prev is not None, f"Preview sticker missing at frame {abs_idx}"
        fx, fy, fw, fh, fa = full_by_frame[abs_idx]
        px, py, pw, ph, pa = m_prev
        assert abs(px * scale_up - fx) <= 2.0, f"frame={abs_idx} x mismatch"
        assert abs(py * scale_up - fy) <= 2.0, f"frame={abs_idx} y mismatch"
        assert abs(pw * scale_up - fw) <= 2.5, f"frame={abs_idx} w mismatch"
        assert abs(pa - fa) <= 4.0 / 255.0 + 1e-4, f"frame={abs_idx} alpha mismatch {pa*255:.1f} vs {fa*255:.1f}"
        checked += 1

    assert checked >= 30
