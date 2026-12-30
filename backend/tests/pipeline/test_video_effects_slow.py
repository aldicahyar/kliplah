"""Slow per-frame ffmpeg accuracy tests for V15d zoom blocks and transitions (Task 4)."""
from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app.domain.video_effects import FPS, JoinTransition, effective_transitions, frame_index, join_time, video_effect_state
from app.pipeline.render_v2 import (
    PREVIEW_H,
    PREVIEW_W,
    PieceInput,
    PreviewWindow,
    RenderSpec,
    SegmentSpec,
    VideoFx,
    build_render_command_v2,
    render_clip_v2,
)

pytestmark = pytest.mark.slow


def _ffprobe_pts(video: Path) -> list[float]:
    res = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "frame=pts_time",
            "-of",
            "csv=p=0",
            str(video),
        ],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    out: list[float] = []
    for line in res.stdout.splitlines():
        s = line.strip()
        if s:
            out.append(float(s))
    return out


def _iter_rgb_frames(video: Path, width: int, height: int):
    pts_list = _ffprobe_pts(video)
    frame_bytes = width * height * 3
    proc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-i", str(video), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert proc.stdout is not None
    idx = 0
    exited_early = False
    try:
        while True:
            buf = proc.stdout.read(frame_bytes)
            if len(buf) < frame_bytes:
                break
            pts = pts_list[idx] if idx < len(pts_list) else idx / FPS
            yield idx, pts, np.frombuffer(buf, dtype=np.uint8).reshape((height, width, 3))
            idx += 1
    except GeneratorExit:
        exited_early = True
        proc.kill()
        raise
    finally:
        proc.stdout.close()
        stderr = proc.stderr.read().decode("utf-8", "replace") if proc.stderr else ""
        if proc.stderr:
            proc.stderr.close()
        rc = proc.wait(timeout=30)
        if not exited_early and rc != 0:
            raise AssertionError(f"ffmpeg decode failed ({rc}): {stderr}")


def _make_25fps_pattern_source(
    path: Path,
    dur_s: float,
    *,
    bg_rgb: tuple[int, int, int] = (40, 64, 96),
    dot_xy: tuple[int, int] = (700, 700),
    extra_dots: list[tuple[int, int]] | None = None,
    dot_radius: int = 12,
    grid_step: int = 0,
) -> Path:
    img = Image.new("RGB", (1080, 1920), bg_rgb)
    draw = ImageDraw.Draw(img)
    if grid_step > 0:
        grid_col = (bg_rgb[0] + 18, bg_rgb[1] + 18, bg_rgb[2] + 18)
        for x in range(0, 1080, grid_step):
            if x < 420:  # keep right/patch regions undisturbed if needed
                continue
            draw.line([(x, 0), (x, 1200)], fill=grid_col, width=2)
        for y in range(0, 1200, grid_step):
            draw.line([(420, y), (1080, y)], fill=grid_col, width=2)
    for dx, dy in [dot_xy, *(extra_dots or [])]:
        draw.ellipse([dx - dot_radius, dy - dot_radius, dx + dot_radius, dy + dot_radius], fill=(255, 255, 255))
    png = path.with_suffix(".png")
    img.save(png)
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-loop",
            "1",
            "-r",
            "25",
            "-t",
            f"{dur_s:.3f}",
            "-i",
            str(png),
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:sample_rate=48000:duration={dur_s:.3f}",
            "-c:v",
            "libx264",
            "-crf",
            "10",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(path),
        ],
        check=True,
        timeout=60,
    )
    return path


def _make_25fps_solid_source(path: Path, dur_s: float, hex_color: str) -> Path:
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c={hex_color}:s=1080x1920:r=25:d={dur_s:.3f}",
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:sample_rate=48000:duration={dur_s:.3f}",
            "-c:v",
            "libx264",
            "-crf",
            "10",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(path),
        ],
        check=True,
        timeout=60,
    )
    return path


def _dot_centroid(frame: np.ndarray, threshold: int = 200) -> tuple[float, float]:
    # Bright dot pixels have R, G, B all high (pure white against mid-dark background).
    mask = (frame[:, :, 0] > threshold) & (frame[:, :, 1] > threshold) & (frame[:, :, 2] > threshold)
    ys, xs = np.nonzero(mask)
    assert len(xs) >= 15, f"Dot not found (pixel count={len(xs)})"
    return float(xs.mean()), float(ys.mean())


def _local_dot_centroid(frame: np.ndarray, exp_x: float, exp_y: float, radius: int = 36, threshold: int = 200) -> tuple[float, float]:
    x0 = max(0, int(round(exp_x)) - radius)
    x1 = min(frame.shape[1], int(round(exp_x)) + radius + 1)
    y0 = max(0, int(round(exp_y)) - radius)
    y1 = min(frame.shape[0], int(round(exp_y)) + radius + 1)
    patch = frame[y0:y1, x0:x1]
    mask = (patch[:, :, 0] > threshold) & (patch[:, :, 1] > threshold) & (patch[:, :, 2] > threshold)
    ys, xs = np.nonzero(mask)
    assert len(xs) >= 10, f"Local dot near ({exp_x:.1f},{exp_y:.1f}) not found (count={len(xs)})"
    return float(xs.mean() + x0), float(ys.mean() + y0)


def test_slow_joins_on_frame_grid(tmp_path: Path):
    p0 = _make_25fps_solid_source(tmp_path / "p0.mp4", 1.5, "#C04040")
    p1 = _make_25fps_solid_source(tmp_path / "p1.mp4", 2.0, "#40C040")
    p2 = _make_25fps_solid_source(tmp_path / "p2.mp4", 2.5, "#4040C0")

    # Tie .5 join at 0.75 (half-up frame 23 = 0.7667) and off-grid join at 2.016 (frame 60 = 2.000)
    effects = [{"id": "z1", "type": "zoom", "start": 2.5, "end": 3.2, "scale": 1.3, "motion": "smooth", "x": 0.5, "y": 0.5}]
    segs = [
        SegmentSpec(0.0, 0.75, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(0.75, 2.016, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(2.016, 3.516, 2, "face_crop", {"x": 0.5, "zoom": 1.0}),
    ]
    spec = RenderSpec(
        pieces=[
            PieceInput(p0, 0.0, 0.75, 1080, 1920, True),
            PieceInput(p1, 0.0, 1.266, 1080, 1920, True),
            PieceInput(p2, 0.0, 1.5, 1080, 1920, True),
        ],
        segments=segs,
        video_fx=VideoFx(effects=tuple(effects), transitions=()),
    )
    out = render_clip_v2(spec, tmp_path / "out_joins")

    dominant_per_frame: list[tuple[int, float, int]] = []
    for idx, pts, frame in _iter_rgb_frames(out, 1080, 1920):
        patch = frame[900:1020, 480:600].mean(axis=(0, 1))
        dominant_per_frame.append((idx, pts, int(np.argmax(patch))))

    first_green = next(item for item in dominant_per_frame if item[2] == 1)
    first_blue = next(item for item in dominant_per_frame if item[2] == 2)
    j1 = join_time(0.75)  # 23 / 30 = 0.7667
    j2 = join_time(2.016)  # 60 / 30 = 2.000
    assert first_green[0] == frame_index(0.75) == 23
    assert abs(first_green[1] - j1) <= 0.002
    assert first_blue[0] == frame_index(2.016) == 60
    assert abs(first_blue[1] - j2) <= 0.002


def test_slow_zoom_per_frame_matches_table(tmp_path: Path):
    # Full 12x21 grid of dots across 1080x1920 (minimum neighbor spacing ~85 px)
    grid_dots = [
        (70 + c * 85, 70 + r * 89)
        for r in range(21)
        for c in range(12)
    ]
    src = _make_25fps_pattern_source(
        tmp_path / "dot_25.mp4",
        9.0,
        bg_rgb=(40, 64, 96),
        dot_xy=grid_dots[0],
        extra_dots=grid_dots[1:],
        dot_radius=8,
    )
    effects = [
        {"id": "z_inst_ulp", "type": "zoom", "start": 3.7, "end": 4.4, "scale": 1.5, "motion": "instant", "x": 0.5, "y": 0.5},
        {"id": "z_smooth", "type": "zoom", "start": 2.016, "end": 3.4, "scale": 1.4, "motion": "smooth", "x": 0.5, "y": 0.5},
        {"id": "z_slow_edge", "type": "zoom", "start": 4.6, "end": 6.4, "scale": 2.0, "motion": "slow", "x": 0.0, "y": 0.31},
        {"id": "z_slow_mid", "type": "zoom", "start": 6.6, "end": 8.4, "scale": 1.8, "motion": "slow", "x": 0.5, "y": 0.5},
    ]
    segs = [
        SegmentSpec(0.0, 0.716, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(0.716, 2.016, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(2.016, 8.6, 2, "face_crop", {"x": 0.5, "zoom": 1.0}),
    ]
    spec = RenderSpec(
        pieces=[
            PieceInput(src, 0.0, 0.716, 1080, 1920, True),
            PieceInput(src, 0.0, 1.3, 1080, 1920, True),
            PieceInput(src, 0.0, 6.584, 1080, 1920, True),
        ],
        segments=segs,
        video_fx=VideoFx(effects=tuple(effects), transitions=()),
    )
    out = render_clip_v2(spec, tmp_path / "out_zoom")

    prev_slow_meas: tuple[float, float] | None = None
    prev_slow_exp: tuple[float, float] | None = None
    checked_counts = {"z_inst_ulp": 0, "z_smooth": 0, "z_slow_edge": 0, "z_slow_mid": 0}
    max_err_by_eff = {k: 0.0 for k in checked_counts}
    saw_frame_111 = False

    for idx, pts, frame in _iter_rgb_frames(out, 1080, 1920):
        assert frame[0, :, :].mean() > 15.0
        assert frame[-1, :, :].mean() > 15.0
        assert frame[:, 0, :].mean() > 15.0
        assert frame[:, -1, :].mean() > 15.0

        active_key = None
        for eff in effects:
            if eff["start"] - 1e-6 <= pts < eff["end"] - 1e-6:
                active_key = eff["id"]
                break
        if active_key is None:
            continue

        checked_counts[active_key] += 1
        eff_match = next(e for e in effects if e["id"] == active_key)
        st = video_effect_state(max(eff_match["start"], pts) if idx == 111 and active_key == "z_inst_ulp" else pts, effects, [])
        if idx == 111:
            assert active_key == "z_inst_ulp"
            assert st.scale == pytest.approx(1.5, abs=1e-6)
            saw_frame_111 = True

        visible_checked = 0
        for dx, dy in grid_dots:
            exp_x = (dx + 0.5 - st.x0) * st.scale - 0.5
            exp_y = (dy + 0.5 - st.y0) * st.scale - 0.5
            if 38.0 <= exp_x <= 1042.0 and 38.0 <= exp_y <= 1882.0:
                mx, my = _local_dot_centroid(frame, exp_x, exp_y, radius=22, threshold=180)
                ex = abs(mx - exp_x)
                ey = abs(my - exp_y)
                max_err_by_eff[active_key] = max(max_err_by_eff[active_key], ex, ey)
                assert ex <= 1.5, f"{active_key} idx={idx} dot=({dx},{dy}): x {mx:.2f} != {exp_x:.2f} (err={ex:.2f})"
                assert ey <= 1.5, f"{active_key} idx={idx} dot=({dx},{dy}): y {my:.2f} != {exp_y:.2f} (err={ey:.2f})"
                visible_checked += 1
        assert visible_checked >= 20

        if active_key == "z_slow_mid":
            ref_x = (580.0 + 0.5 - st.x0) * st.scale - 0.5
            ref_y = (960.0 + 0.5 - st.y0) * st.scale - 0.5
            mx, my = _local_dot_centroid(frame, ref_x, ref_y, radius=22, threshold=180)
            if prev_slow_meas is not None and prev_slow_exp is not None:
                meas_step = math.hypot(mx - prev_slow_meas[0], my - prev_slow_meas[1])
                exp_step = math.hypot(ref_x - prev_slow_exp[0], ref_y - prev_slow_exp[1])
                assert meas_step <= exp_step + 1.5, f"slow jump {meas_step:.2f} > {exp_step:.2f} + 1.5 at pts={pts:.4f}"
            prev_slow_meas = (mx, my)
            prev_slow_exp = (ref_x, ref_y)

    assert saw_frame_111
    for k, cnt in checked_counts.items():
        assert cnt >= 20, f"{k} count={cnt}, max_err={max_err_by_eff[k]:.2f}"


def test_slow_transitions_per_frame_match_table(tmp_path: Path):
    src = _make_25fps_pattern_source(
        tmp_path / "trans_25.mp4",
        6.5,
        bg_rgb=(88, 112, 136),
        dot_xy=(700, 480),
        dot_radius=12,
    )
    raw_segs = [
        {"start": 0.0, "end": 0.716, "piece_index": 0},
        {"start": 0.716, "end": 2.016, "piece_index": 1, "transition": {"type": "dip_black", "duration": 0.4}},
        {"start": 2.016, "end": 3.216, "piece_index": 2, "transition": {"type": "dip_white", "duration": 0.4}},
        {"start": 3.216, "end": 4.416, "piece_index": 3, "transition": {"type": "flash", "duration": 0.2}},
        {"start": 4.416, "end": 5.800, "piece_index": 4, "transition": {"type": "zoom_through", "duration": 0.4}},
    ]
    trs = effective_transitions(raw_segs, [])
    segs = [
        SegmentSpec(0.0, 0.716, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(0.716, 2.016, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(2.016, 3.216, 2, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(3.216, 4.416, 3, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(4.416, 5.800, 4, "face_crop", {"x": 0.5, "zoom": 1.0}),
    ]
    pieces = [
        PieceInput(src, 0.0, 0.716, 1080, 1920, True),
        PieceInput(src, 0.0, 1.300, 1080, 1920, True),
        PieceInput(src, 0.0, 1.200, 1080, 1920, True),
        PieceInput(src, 0.0, 1.200, 1080, 1920, True),
        PieceInput(src, 0.0, 1.384, 1080, 1920, True),
    ]
    out_fx = render_clip_v2(
        RenderSpec(pieces=pieces, segments=segs, video_fx=VideoFx(effects=(), transitions=tuple(trs))),
        tmp_path / "out_tr_fx",
    )

    base_rgb = np.array([88.0, 112.0, 136.0])
    checked_trs = {tr.type: 0 for tr in trs}
    peak_alpha = {tr.type: 0.0 for tr in trs}

    for _idx, pts, frame in _iter_rgb_frames(out_fx, 1080, 1920):
        # Measure untouched baseline RGB right on first calm frame
        if pts < 0.2 and abs(pts) < 0.02:
            base_rgb = frame[1400:1650, 100:350].mean(axis=(0, 1))
        st = video_effect_state(pts, [], raw_segs)
        matched_tr = None
        for tr in trs:
            if tr.j - tr.h <= pts < tr.j + tr.h - 1e-6:
                matched_tr = tr
                break
        if matched_tr is None:
            continue
        checked_trs[matched_tr.type] += 1
        if matched_tr.type == "zoom_through":
            exp_x = (700.0 - st.x0) * st.scale
            exp_y = (480.0 - st.y0) * st.scale
            mx, my = _dot_centroid(frame, threshold=200)
            assert abs(mx - exp_x) <= 1.5, f"zoom_through pts={pts:.4f}: x {mx:.2f} != {exp_x:.2f}"
            assert abs(my - exp_y) <= 1.5, f"zoom_through pts={pts:.4f}: y {my:.2f} != {exp_y:.2f}"
        else:
            peak_alpha[matched_tr.type] = max(peak_alpha[matched_tr.type], st.alpha)
            target = np.array([255.0, 255.0, 255.0]) if st.color == "#FFFFFF" else np.array([0.0, 0.0, 0.0])
            exp_rgb = base_rgb * (1.0 - st.alpha) + target * st.alpha
            meas_rgb = frame[1400:1650, 100:350].mean(axis=(0, 1))
            err = float(np.max(np.abs(meas_rgb - exp_rgb)))
            assert err <= 3.0, f"{matched_tr.type} pts={pts:.4f} alpha={st.alpha:.3f}: {meas_rgb} vs {exp_rgb} (err={err:.2f})"

    for tr in trs:
        assert checked_trs[tr.type] >= 5
        if tr.type != "zoom_through":
            assert peak_alpha[tr.type] > 0.99


def test_slow_full_range_dips(tmp_path: Path):
    src = tmp_path / "yuvj_grad.mp4"
    # Full-range gradient 0..255 vertical across frame, 25 fps, 3s
    fc_src = (
        "color=c=#000000:s=1080x1920:r=25:d=3,format=rgb24,"
        "geq=r='trunc(255*Y/1919)':g='trunc(255*Y/1919)':b='trunc(255*Y/1919)',"
        "scale=out_color_matrix=bt709:out_range=pc,format=yuvj420p[v];"
        "sine=frequency=440:sample_rate=48000:duration=3,aformat=channel_layouts=stereo[a]"
    )
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-filter_complex",
            fc_src,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-t",
            "3",
            "-c:v",
            "libx264",
            "-crf",
            "10",
            "-pix_fmt",
            "yuvj420p",
            "-color_range",
            "pc",
            "-c:a",
            "aac",
            str(src),
        ],
        check=True,
        timeout=60,
    )
    probe = json.loads(
        subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_range", "-of", "json", str(src)],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout
    )
    assert probe["streams"][0].get("color_range") == "pc"

    raw_segs = [
        {"start": 0.0, "end": 1.0, "piece_index": 0},
        {"start": 1.0, "end": 2.0, "piece_index": 1, "transition": {"type": "dip_black", "duration": 0.4}},
        {"start": 2.0, "end": 3.0, "piece_index": 2, "transition": {"type": "dip_white", "duration": 0.4}},
    ]
    trs = effective_transitions(raw_segs, [])
    segs = [
        SegmentSpec(0.0, 1.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(1.0, 2.0, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(2.0, 3.0, 2, "face_crop", {"x": 0.5, "zoom": 1.0}),
    ]
    pieces = [
        PieceInput(src, 0.0, 1.0, 1080, 1920, True),
        PieceInput(src, 0.0, 1.0, 1080, 1920, True),
        PieceInput(src, 0.0, 1.0, 1080, 1920, True),
    ]
    out_fx = render_clip_v2(
        RenderSpec(pieces=pieces, segments=segs, video_fx=VideoFx(effects=(), transitions=tuple(trs))),
        tmp_path / "out_pc_fx",
    )
    out_plain = render_clip_v2(
        RenderSpec(pieces=pieces, segments=segs, video_fx=None),
        tmp_path / "out_pc_plain",
    )

    black_peak: float | None = None
    white_peak: float | None = None
    outside_frames: dict[int, np.ndarray] = {}
    for idx, pts, frame in _iter_rgb_frames(out_fx, 1080, 1920):
        if abs(pts - 1.0) < 0.02:
            black_peak = float(frame[900:1020, 480:600].mean())
        elif abs(pts - 2.0) < 0.02:
            white_peak = float(frame[900:1020, 480:600].mean())
        elif abs(pts - 0.5) < 0.02 or abs(pts - 2.6) < 0.02:
            outside_frames[idx] = frame.copy()

    assert black_peak is not None and black_peak <= 3.0, f"dip_black on yuvj failed: RGB mean={black_peak}"
    assert white_peak is not None and white_peak >= 252.0, f"dip_white on yuvj failed: RGB mean={white_peak}"

    for idx, _pts, plain_frame in _iter_rgb_frames(out_plain, 1080, 1920):
        if idx in outside_frames:
            diff = float(np.max(np.abs(outside_frames[idx].astype(float) - plain_frame.astype(float))))
            assert diff <= 2.0, f"frame idx={idx} outside dip changed (max diff={diff})"


def test_slow_outside_effects_framemd5_identical(tmp_path: Path):
    src = _make_25fps_pattern_source(
        tmp_path / "md5_25.mp4",
        5.0,
        bg_rgb=(40, 64, 96),
        dot_xy=(700, 700),
        grid_step=80,
    )
    raw_segs = [
        {"start": 0.0, "end": 1.116, "piece_index": 0},
        {"start": 1.116, "end": 2.816, "piece_index": 1},
        {"start": 2.816, "end": 4.200, "piece_index": 2, "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    effects = [{"id": "z1", "type": "zoom", "start": 0.4, "end": 1.6, "scale": 1.3, "motion": "smooth", "x": 0.5, "y": 0.5}]
    trs = effective_transitions(raw_segs, effects)
    segs = [
        SegmentSpec(0.0, 1.116, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(1.116, 2.816, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
        SegmentSpec(2.816, 4.200, 2, "face_crop", {"x": 0.5, "zoom": 1.0}),
    ]
    pieces = [
        PieceInput(src, 0.0, 1.116, 1080, 1920, True),
        PieceInput(src, 0.0, 1.700, 1080, 1920, True),
        PieceInput(src, 0.0, 1.384, 1080, 1920, True),
    ]
    fx = VideoFx(effects=tuple(effects), transitions=tuple(trs))
    cmd_fx = build_render_command_v2(
        RenderSpec(pieces=pieces, segments=segs, video_fx=fx),
        tmp_path / "fx.mp4",
    )
    # Force exact frame grid on the baseline without effects by using empty VideoFx((), ()),
    # whose filtergraph sets exact segment frames and clean settb=1/30,setpts=N/30/TB on [vc].
    cmd_plain_grid = build_render_command_v2(
        RenderSpec(pieces=pieces, segments=segs, video_fx=VideoFx(effects=(), transitions=())),
        tmp_path / "plain.mp4",
    )

    def _run_framemd5(base_cmd: list[str]) -> list[tuple[int, str]]:
        i_fc = base_cmd.index("-filter_complex")
        fc = base_cmd[i_fc + 1]
        in_args = base_cmd[:i_fc]
        out_label = base_cmd[base_cmd.index("-map") + 1]
        run_cmd = [
            *in_args,
            "-filter_complex",
            fc,
            "-map",
            out_label,
            "-f",
            "framemd5",
            "-",
            "-map",
            "[ao]",
            "-f",
            "null",
            "-",
        ]
        res = subprocess.run(run_cmd, capture_output=True, text=True, check=True, timeout=60)
        rows: list[tuple[int, str]] = []
        for line in res.stdout.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [p.strip() for p in line.split(",")]
            rows.append((int(parts[2]), parts[5]))  # (pts, md5)
        return rows

    rows_fx = _run_framemd5(cmd_fx)
    rows_plain = _run_framemd5(cmd_plain_grid)
    assert len(rows_fx) == len(rows_plain)

    j_dip = join_time(2.816)  # 84/30 = 2.8
    h_dip = trs[0].h
    compared = 0
    for (pts_fx, hash_fx), (pts_pl, hash_pl) in zip(rows_fx, rows_plain):
        t = pts_pl / FPS
        in_zoom = 0.4 - 1e-6 <= t < 1.6 + 1e-6
        in_dip = (j_dip - h_dip - 1e-6) <= t < (j_dip + h_dip + 1e-6)
        if not in_zoom and not in_dip:
            assert pts_fx == pts_pl, f"PTS mismatch outside effects at t={t:.4f}: {pts_fx} vs {pts_pl}"
            assert hash_fx == hash_pl, f"framemd5 mismatch outside effects at frame pts={pts_pl} (t={t:.4f})"
            compared += 1
    assert compared >= 60


def _assert_preview_matches_full(
    tmp_path: Path,
    *,
    win_start: float,
    win_end: float,
    dur: float,
    effects: list[dict],
    raw_segs: list[dict],
    tag: str,
):
    src = _make_25fps_pattern_source(
        tmp_path / f"src_{tag}.mp4",
        dur + 0.5,
        bg_rgb=(88, 112, 136),
        dot_xy=(700, 480),
        dot_radius=12,
    )
    trs = effective_transitions(raw_segs, effects)
    segs = [SegmentSpec(s["start"], s["end"], s["piece_index"], "face_crop", {"x": 0.5, "zoom": 1.0}) for s in raw_segs]
    pieces = [PieceInput(src, 0.0, s["end"] - s["start"], 1080, 1920, True) for s in raw_segs]
    spec = RenderSpec(pieces=pieces, segments=segs, video_fx=VideoFx(effects=tuple(effects), transitions=tuple(trs)))

    full_out = render_clip_v2(spec, tmp_path / f"full_{tag}")
    prev_partial = tmp_path / f"prev_{tag}.partial.mp4"
    subprocess.run(
        build_render_command_v2(spec, prev_partial, window=PreviewWindow(win_start, win_end)),
        check=True,
        timeout=60,
    )

    k_win_start = int(math.floor(win_start * FPS + 1e-6))
    w_start_grid = k_win_start / FPS

    full_by_frame: dict[int, tuple[tuple[float, float] | None, np.ndarray]] = {}
    for _idx, pts, frame in _iter_rgb_frames(full_out, 1080, 1920):
        k = int(round(pts * FPS))
        st = video_effect_state(pts, effects, raw_segs)
        dot = _dot_centroid(frame, threshold=200) if st.alpha < 0.2 else None
        patch = frame[1400:1650, 100:350].mean(axis=(0, 1))
        full_by_frame[k] = (dot, patch)

    matched = 0
    for _idx, pts_p, frame_p in _iter_rgb_frames(prev_partial, 540, 960):
        k = k_win_start + int(round(pts_p * FPS))
        if k not in full_by_frame:
            continue
        matched += 1
        full_dot, full_patch = full_by_frame[k]
        if full_dot is not None:
            prev_dot = _dot_centroid(frame_p, threshold=200)
            # Scale 540x960 centroid to 1080x1920 space (<= 2 px)
            dx = abs(prev_dot[0] * 2.0 - full_dot[0])
            dy = abs(prev_dot[1] * 2.0 - full_dot[1])
            assert dx <= 2.0 and dy <= 2.0, f"{tag} k={k}: dot prev*2=({prev_dot[0]*2:.2f},{prev_dot[1]*2:.2f}) vs full={full_dot}"
        prev_patch = frame_p[700:825, 50:175].mean(axis=(0, 1))
        assert float(np.max(np.abs(prev_patch - full_patch))) <= 4.0, (
            f"{tag} k={k}: patch prev={prev_patch} vs full={full_patch}"
        )
    assert matched >= 200


def test_slow_preview_window_mid_ramp_matches_full(tmp_path: Path):
    dur = 11.832
    raw_segs = [
        {"start": 0.0, "end": 5.916, "piece_index": 0},
        {"start": 5.916, "end": dur, "piece_index": 1, "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    effects = [
        {"id": "z1", "type": "zoom", "start": 4.2, "end": 5.5, "scale": 1.5, "motion": "smooth", "x": 0.5, "y": 0.5},
    ]
    # Start window mid-ramp at t=4.38 (off-grid) covering zoom ramp-in, dip_black at J=5.9, and trailing part
    _assert_preview_matches_full(
        tmp_path,
        win_start=4.38,
        win_end=11.6,
        dur=dur,
        effects=effects,
        raw_segs=raw_segs,
        tag="mid_ramp",
    )


def test_slow_preview_window_clamped_matches_full(tmp_path: Path):
    dur = 11.832  # dur - 8 = 3.832 is off-grid
    raw_segs = [
        {"start": 0.0, "end": 6.416, "piece_index": 0},
        {"start": 6.416, "end": dur, "piece_index": 1, "transition": {"type": "dip_white", "duration": 0.4}},
    ]
    effects = [
        {"id": "z1", "type": "zoom", "start": 3.7, "end": 5.2, "scale": 1.4, "motion": "smooth", "x": 0.5, "y": 0.5},
        {"id": "z2", "type": "zoom", "start": 8.0, "end": 11.4, "scale": 1.35, "motion": "slow", "x": 0.85, "y": 0.15},
    ]
    _assert_preview_matches_full(
        tmp_path,
        win_start=dur - 8.0,
        win_end=dur,
        dur=dur,
        effects=effects,
        raw_segs=raw_segs,
        tag="clamped",
    )


def test_slow_preview_window_mid_dip_matches_full(tmp_path: Path):
    dur = 12.0
    raw_segs = [
        {"start": 0.0, "end": 5.0, "piece_index": 0},
        {"start": 5.0, "end": dur, "piece_index": 1, "transition": {"type": "dip_black", "duration": 0.8}},
    ]
    # Transition spans [4.6, 5.4]; start window inside left dip slope at t = 4.78 (off-grid)
    _assert_preview_matches_full(
        tmp_path,
        win_start=4.78,
        win_end=11.78,
        dur=dur,
        effects=[],
        raw_segs=raw_segs,
        tag="mid_dip",
    )


def test_slow_frame123_punch_in_and_dip_flash_peaks(tmp_path: Path):
    # 1) Punch-in starting at 4.1 (frame 123) must already be zoomed at frame 123
    src_dot = _make_25fps_pattern_source(
        tmp_path / "dot123.mp4",
        5.0,
        bg_rgb=(40, 64, 96),
        dot_xy=(700, 700),
        dot_radius=12,
    )
    eff_123 = [{"id": "z123", "type": "zoom", "start": 4.1, "end": 4.8, "scale": 1.6, "motion": "instant", "x": 0.5, "y": 0.5}]
    out_punch = render_clip_v2(
        RenderSpec(
            pieces=[PieceInput(src_dot, 0.0, 5.0, 1080, 1920, True)],
            segments=[SegmentSpec(0.0, 5.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
            video_fx=VideoFx(effects=tuple(eff_123), transitions=()),
        ),
        tmp_path / "out_punch123",
    )
    frames_p = {idx: frame for idx, _pts, frame in _iter_rgb_frames(out_punch, 1080, 1920) if idx in (122, 123)}
    mx122, my122 = _dot_centroid(frames_p[122], threshold=180)
    mx123, my123 = _dot_centroid(frames_p[123], threshold=180)
    assert abs(mx122 - 700.0) <= 2.0 and abs(my122 - 700.0) <= 2.0
    st123 = video_effect_state(4.1, eff_123, [])
    assert abs(mx123 - ((700.0 + 0.5 - st123.x0) * st123.scale - 0.5)) <= 2.0
    assert abs(my123 - ((700.0 + 0.5 - st123.y0) * st123.scale - 0.5)) <= 2.0

    # 2) dip_black with J=4.1 -> peak black luma <= 18 (TV black = 16); flash with J=16.4 -> peak full white >= 253
    src_solid = _make_25fps_solid_source(tmp_path / "solid17.mp4", 17.5, "#6080A0")
    segs_raw = [
        {"start": 0.0, "end": 4.1, "piece_index": 0},
        {"start": 4.1, "end": 16.4, "piece_index": 1, "transition": {"type": "dip_black", "duration": 0.4}},
        {"start": 16.4, "end": 17.4, "piece_index": 2, "transition": {"type": "flash", "duration": 0.2}},
    ]
    trs = effective_transitions(segs_raw, [])
    out_tr = render_clip_v2(
        RenderSpec(
            pieces=[
                PieceInput(src_solid, 0.0, 4.1, 1080, 1920, True),
                PieceInput(src_solid, 0.0, 12.3, 1080, 1920, True),
                PieceInput(src_solid, 0.0, 1.0, 1080, 1920, True),
            ],
            segments=[
                SegmentSpec(0.0, 4.1, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
                SegmentSpec(4.1, 16.4, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
                SegmentSpec(16.4, 17.4, 2, "face_crop", {"x": 0.5, "zoom": 1.0}),
            ],
            video_fx=VideoFx(effects=(), transitions=tuple(trs)),
        ),
        tmp_path / "out_dip_flash",
    )
    min_dip = 255.0
    max_flash = 0.0
    for idx, _pts, frame in _iter_rgb_frames(out_tr, 1080, 1920):
        mean_rgb = float(frame[500:1400, 200:880].mean())
        if 120 <= idx <= 126:
            min_dip = min(min_dip, mean_rgb)
        if 489 <= idx <= 495:
            max_flash = max(max_flash, mean_rgb)
    assert min_dip <= 2.0, f"dip_black at J=4.1 peak RGB={min_dip:.2f} (expected <= 2.0)"
    assert max_flash >= 253.0, f"flash at J=16.4 peak RGB={max_flash:.2f} (expected >= 253.0)"


def test_slow_fx_chain_pts_monotonic_0_to_1100():
    import re
    from app.pipeline.video_effects import video_fx_filters

    eff = [{"id": "z", "type": "zoom", "start": 4.1, "end": 4.5, "scale": 1.3, "motion": "instant", "x": 0.5, "y": 0.5}]
    segs = [
        {"start": 0.0, "end": 16.4},
        {"start": 16.4, "end": 37.0, "transition": {"type": "flash", "duration": 0.2}},
    ]
    trs = effective_transitions(segs, eff)
    parts = video_fx_filters("base", "vfx", VideoFx(effects=tuple(eff), transitions=tuple(trs)), total_frames=1110)
    fc = "color=c=#204060:s=1080x1920:r=30:d=37,format=yuv420p[base];" + ";".join(parts) + ";[vfx]showinfo[out]"
    res = subprocess.run(
        ["ffmpeg", "-v", "info", "-filter_complex", fc, "-map", "[out]", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=True,
        timeout=90,
    )
    matches = re.findall(r"\bn:\s*(\d+)\s+pts:\s*(\d+)\b", res.stderr)
    assert len(matches) == 1110
    pts_list = [(int(n), int(p)) for n, p in matches]
    for expected in range(1101):
        n_val, p_val = pts_list[expected]
        assert n_val == expected and p_val == expected, f"Mismatch at frame {expected}: n={n_val}, pts={p_val}"


def test_slow_effected_preview_sticker_frame91_matches_full(tmp_path: Path):
    from app.pipeline.render_v2 import PREVIEW_H, PREVIEW_W, PngOverlay

    src = _make_25fps_solid_source(tmp_path / "bg5.mp4", 5.0, "#102030")
    sticker_png = tmp_path / "box.png"
    Image.new("RGBA", (240, 240), (255, 255, 255, 255)).save(sticker_png)

    eff = [{"id": "z", "type": "zoom", "start": 0.2, "end": 0.8, "scale": 1.2, "motion": "instant", "x": 0.5, "y": 0.5}]
    overlays = [
        PngOverlay(
            sticker_png,
            x=0.5,
            y=0.5,
            size=240,
            height=240,
            start=3.02,
            end=3.6,
            in_type="pop",
            out_type="fade",
            legacy=False,
        )
    ]
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 5.0, 1080, 1920, True)],
        segments=[SegmentSpec(0.0, 5.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        png_overlays=overlays,
        video_fx=VideoFx(effects=tuple(eff), transitions=()),
    )

    out_full = render_clip_v2(spec, tmp_path / "full_stk")
    # 3.034 -> k_win_start = 91 -> w_start_grid = 91/30 = 3.033333... (truncated to 90 without integer ticks)
    out_prev = tmp_path / "prev_stk.partial.mp4"
    subprocess.run(
        build_render_command_v2(spec, out_prev, window=PreviewWindow(3.034, 5.0)),
        check=True,
        timeout=60,
    )

    def _sticker_box_w(frame: np.ndarray) -> int:
        # Solid bg is #102030 (R<=22 after yuv420p compression); sticker #FFFFFF pushes R >= 50 even mid-fade/pop.
        mask = frame[:, :, 0] >= 50
        if not mask.any():
            return 0
        xs = np.where(mask)[1]
        return int(xs.max() - xs.min() + 1)

    full_w = {
        idx: _sticker_box_w(f)
        for idx, _pts, f in _iter_rgb_frames(out_full, 1080, 1920)
        if 90 <= idx <= 112
    }
    prev_w = {
        91 + idx: _sticker_box_w(f)
        for idx, _pts, f in _iter_rgb_frames(out_prev, PREVIEW_W, PREVIEW_H)
        if idx <= 21
    }

    scale_ratio = PREVIEW_W / 1080.0
    # Sticker visibility (on vs off) and pop/fade widths must match full render on every frame 91..110
    for fidx in range(91, 111):
        assert (prev_w[fidx] > 0) == (full_w[fidx] > 0), (
            f"Frame {fidx} visibility mismatch: prev={prev_w[fidx]}, full={full_w[fidx]}"
        )
        assert abs(prev_w[fidx] - full_w[fidx] * scale_ratio) <= 4.0, (
            f"Frame {fidx} sticker width mismatch: prev={prev_w[fidx]}, full*r={full_w[fidx] * scale_ratio:.1f}"
        )


def _find_bright_dot_center(frame: np.ndarray) -> tuple[float, float] | None:
    # White dot (255,255,255) over dark blue bg (40,64,96)
    mask = (frame[:, :, 0] > 180) & (frame[:, :, 1] > 180) & (frame[:, :, 2] > 180)
    if not mask.any():
        return None
    ys, xs = np.where(mask)
    return float(xs.mean()), float(ys.mean())


def test_pan_per_frame(tmp_path: Path):
    dot_xy = (680, 620)
    src = _make_25fps_pattern_source(
        tmp_path / "pan_src_25.mp4",
        4.0,
        bg_rgb=(40, 64, 96),
        dot_xy=dot_xy,
        dot_radius=12,
    )
    eff = [
        {
            "id": "zp",
            "type": "zoom",
            "start": 0.8,
            "end": 3.0,
            "scale": 1.6,
            "x": 0.3,
            "y": 0.5,
            "end_x": 0.95,
            "end_y": 0.05,
            "motion": "smooth",
        }
    ]
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 4.0, 1080, 1920, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        video_fx=VideoFx(effects=tuple(eff), transitions=()),
    )
    out = render_clip_v2(spec, tmp_path / "pan_full")
    checked = 0
    max_err = 0.0
    for _idx, pts, frame in _iter_rgb_frames(out, 1080, 1920):
        # Border rows/cols must never be black/empty
        assert frame[0, :, 2].min() > 40 and frame[-1, :, 2].min() > 40
        assert frame[:, 0, 2].min() > 40 and frame[:, -1, 2].min() > 40
        st = video_effect_state(pts, eff, [])
        exp_x = (dot_xy[0] - st.x0) * st.scale
        exp_y = (dot_xy[1] - st.y0) * st.scale
        if not (40 <= exp_x <= 1040 and 40 <= exp_y <= 1880):
            continue
        found = _find_bright_dot_center(frame)
        assert found is not None, f"Dot lost at pts={pts:.6f} exp=({exp_x:.1f},{exp_y:.1f})"
        err = max(abs(found[0] - exp_x), abs(found[1] - exp_y))
        max_err = max(max_err, err)
        assert err <= 1.5, f"pts={pts:.6f} err={err:.3f}px got={found} exp=({exp_x:.2f},{exp_y:.2f})"
        checked += 1
    assert checked >= 30
    print(f"pan checked={checked} max_err={max_err:.3f}px")


def test_pan_preview_window_matches_full(tmp_path: Path):
    dot_xy = (540, 960)
    src = _make_25fps_pattern_source(
        tmp_path / "pan_prev_src.mp4",
        4.0,
        bg_rgb=(40, 64, 96),
        dot_xy=dot_xy,
        dot_radius=12,
    )
    eff = [
        {
            "id": "zp",
            "type": "zoom",
            "start": 0.5,
            "end": 3.5,
            "scale": 1.5,
            "x": 0.3,
            "y": 0.4,
            "end_x": 0.7,
            "end_y": 0.6,
            "motion": "smooth",
        }
    ]
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 4.0, 1080, 1920, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        video_fx=VideoFx(effects=tuple(eff), transitions=()),
    )
    out_full = render_clip_v2(spec, tmp_path / "full")
    win = PreviewWindow(1.517, 3.217)
    out_prev = tmp_path / "prev.partial.mp4"
    subprocess.run(build_render_command_v2(spec, out_prev, window=win), check=True, timeout=60)
    k0 = int(math.floor(win.start * FPS + 1e-6))

    full_dots = {}
    for idx, _pts, frame in _iter_rgb_frames(out_full, 1080, 1920):
        if k0 <= idx <= k0 + 40:
            full_dots[idx] = _find_bright_dot_center(frame)

    scale_up = 1080.0 / PREVIEW_W
    checked = 0
    for idx, _pts, frame in _iter_rgb_frames(out_prev, PREVIEW_W, PREVIEW_H):
        fidx = k0 + idx
        if fidx not in full_dots or full_dots[fidx] is None:
            continue
        found = _find_bright_dot_center(frame)
        assert found is not None
        fx, fy = full_dots[fidx]
        assert abs(found[0] * scale_up - fx) <= 2.0
        assert abs(found[1] * scale_up - fy) <= 2.0
        checked += 1
    assert checked >= 25


def test_zoom_through_in_pan_block_slow(tmp_path: Path):
    dot_xy = (540, 960)
    src = _make_25fps_pattern_source(
        tmp_path / "pan_zt_src.mp4",
        4.0,
        bg_rgb=(40, 64, 96),
        dot_xy=dot_xy,
        dot_radius=12,
    )
    eff = [
        {
            "id": "zp",
            "type": "zoom",
            "start": 1.0,
            "end": 3.0,
            "scale": 1.3,
            "x": 0.2,
            "y": 0.3,
            "end_x": 0.8,
            "end_y": 0.7,
            "motion": "instant",
        }
    ]
    segs_raw = [
        {"start": 0.0, "end": 2.0, "layout": "face_crop"},
        {"start": 2.0, "end": 4.0, "layout": "face_crop", "transition": {"type": "zoom_through", "duration": 0.4}},
    ]
    trs = effective_transitions(segs_raw, eff)
    assert trs[0].center == pytest.approx((0.5, 0.5), abs=1e-6)
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 4.0, 1080, 1920, True)],
        segments=[
            SegmentSpec(0.0, 2.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
            SegmentSpec(2.0, 4.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
        ],
        video_fx=VideoFx(effects=tuple(eff), transitions=tuple(trs)),
    )
    out = render_clip_v2(spec, tmp_path / "zt_pan")
    checked = 0
    for _idx, pts, frame in _iter_rgb_frames(out, 1080, 1920):
        if not (1.8 <= pts < 2.2):
            continue
        st = video_effect_state(pts, eff, segs_raw)
        exp_x = (dot_xy[0] - st.x0) * st.scale
        exp_y = (dot_xy[1] - st.y0) * st.scale
        found = _find_bright_dot_center(frame)
        assert found is not None
        assert max(abs(found[0] - exp_x), abs(found[1] - exp_y)) <= 1.5
        checked += 1
    assert checked >= 10


def _make_vertical_bar_source(path: Path, dur_s: float) -> Path:
    img = Image.new("RGB", (1080, 1920), (20, 20, 20))
    draw = ImageDraw.Draw(img)
    draw.rectangle([500, 300, 580, 1600], fill=(245, 245, 245))
    png = path.with_suffix(".png")
    img.save(png)
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-loop",
            "1",
            "-r",
            "30",
            "-t",
            f"{dur_s:.3f}",
            "-i",
            str(png),
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:sample_rate=48000:duration={dur_s:.3f}",
            "-c:v",
            "libx264",
            "-crf",
            "10",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(path),
        ],
        check=True,
        timeout=60,
    )
    return path


def test_new_zooms_and_transitions_render_cleanly(tmp_path: Path):
    # 1) Four new zooms in a single timeline render (keeps FFmpeg test fast under pytest timeout)
    dot_xy = (760, 620)
    src_dot = _make_25fps_pattern_source(
        tmp_path / "new_zoom_src.mp4",
        6.5,
        bg_rgb=(40, 64, 96),
        dot_xy=dot_xy,
        dot_radius=12,
    )
    zoom_specs = (
        ("zoom_out", 0.5, 1.5, 0.55),
        ("breathe", 2.0, 3.0, 2.5),
        ("crash", 3.5, 4.5, 3.62),
        ("pulse", 5.0, 6.0, 5.22),
    )
    zoom_effects = [
        {
            "id": f"z_{motion}",
            "type": "zoom",
            "start": z0,
            "end": z1,
            "scale": 1.4,
            "x": 0.5,
            "y": 0.5,
            "motion": motion,
        }
        for motion, z0, z1, _ in zoom_specs
    ]
    out_zoom = render_clip_v2(
        RenderSpec(
            pieces=[PieceInput(src_dot, 0.0, 6.4, 1080, 1920, True)],
            segments=[SegmentSpec(0.0, 6.4, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
            video_fx=VideoFx(effects=tuple(zoom_effects), transitions=()),
        ),
        tmp_path / "zoom_all_new",
    )
    zoom_wanted = {frame_index(0.1): "base"}
    for motion, _, _, sample_t in zoom_specs:
        zoom_wanted[frame_index(sample_t)] = motion
    zoom_frames = {
        name: f.copy()
        for idx, _pts, f in _iter_rgb_frames(out_zoom, 1080, 1920)
        if (name := zoom_wanted.get(idx)) is not None
    }
    c_out = _dot_centroid(zoom_frames["base"], threshold=180)
    for motion, _, _, _ in zoom_specs:
        c_in = _dot_centroid(zoom_frames[motion], threshold=180)
        assert math.hypot(c_in[0] - c_out[0], c_in[1] - c_out[1]) > 15.0, (
            f"{motion}: dot did not move meaningfully ({c_out} -> {c_in})"
        )

    # 2) flash_zoom, double_flash, warm_flash, dip_snap on solid mid-blue background in one timeline
    src_solid = _make_25fps_solid_source(tmp_path / "new_tr_solid.mp4", 1.2, "#406080")
    segs_raw = [
        {"start": 0.0, "end": 1.0, "piece_index": 0},
        {"start": 1.0, "end": 2.0, "piece_index": 1, "transition": {"type": "flash_zoom", "duration": 0.4}},
        {"start": 2.0, "end": 3.0, "piece_index": 2, "transition": {"type": "double_flash", "duration": 0.4}},
        {"start": 3.0, "end": 4.0, "piece_index": 3, "transition": {"type": "warm_flash", "duration": 0.35}},
        {"start": 4.0, "end": 5.0, "piece_index": 4, "transition": {"type": "dip_snap", "duration": 0.35}},
    ]
    trs = effective_transitions(segs_raw, [])
    out_tr = render_clip_v2(
        RenderSpec(
            pieces=[PieceInput(src_solid, 0.0, 1.0, 1080, 1920, True) for _ in range(5)],
            segments=[SegmentSpec(float(i), float(i + 1), i, "face_crop", {"x": 0.5, "zoom": 1.0}) for i in range(5)],
            video_fx=VideoFx(effects=(), transitions=tuple(trs)),
        ),
        tmp_path / "tr_color_new",
    )
    h_df = trs[1].h
    tr_wanted = {
        frame_index(0.2): "base",
        frame_index(1.0): "flash_zoom",
        frame_index(2.0 - 0.48 * h_df): "df_p1",
        frame_index(2.0): "df_mid",
        frame_index(2.0 + 0.43 * h_df): "df_p2",
        frame_index(3.0): "warm_flash",
        frame_index(4.0) - 1: "ds_pre",
        frame_index(4.0): "ds_cut",
        frame_index(4.3): "ds_post",
    }
    tr_rgb = {
        name: f[700:1200, 300:780].mean(axis=(0, 1))
        for idx, _pts, f in _iter_rgb_frames(out_tr, 1080, 1920)
        if (name := tr_wanted.get(idx)) is not None
    }
    base_rgb = tr_rgb["base"]
    assert tr_rgb["flash_zoom"].mean() > base_rgb.mean() + 80.0
    assert tr_rgb["df_p1"].mean() > tr_rgb["df_mid"].mean() + 40.0
    assert tr_rgb["df_p2"].mean() > tr_rgb["df_mid"].mean() + 40.0
    assert tr_rgb["warm_flash"][0] > tr_rgb["warm_flash"][2] + 30.0, f"warm_flash RGB={tr_rgb['warm_flash']}"
    assert tr_rgb["warm_flash"].mean() > base_rgb.mean() + 80.0
    # At default dur=0.35 (h=0.175), cut_start = j - 0.02975s falls inside (j - 1/30, j),
    # so frame j-1 is still clear (matching video_effect_state) and frame j is pure black.
    st_ds_pre = video_effect_state((frame_index(4.0) - 1) / FPS, [], segs_raw)
    assert st_ds_pre.alpha == pytest.approx(0.0, abs=1e-6)
    assert tr_rgb["ds_pre"].mean() > base_rgb.mean() - 5.0, f"dip_snap pre-cut RGB={tr_rgb['ds_pre']}"
    assert tr_rgb["ds_cut"].mean() < 5.0, f"dip_snap cut RGB={tr_rgb['ds_cut']}"
    assert tr_rgb["ds_post"].mean() > base_rgb.mean() - 10.0

    # 3) blur_through reduces spatial gradient variance at j
    src_grid = _make_25fps_pattern_source(
        tmp_path / "blur_grid.mp4",
        1.2,
        bg_rgb=(35, 55, 80),
        dot_xy=(700, 600),
        dot_radius=20,
        grid_step=40,
    )
    segs_blur = [
        {"start": 0.0, "end": 1.0, "piece_index": 0},
        {"start": 1.0, "end": 2.0, "piece_index": 1, "transition": {"type": "blur_through", "duration": 0.45}},
    ]
    trs_blur = effective_transitions(segs_blur, [])
    out_blur = render_clip_v2(
        RenderSpec(
            pieces=[PieceInput(src_grid, 0.0, 1.0, 1080, 1920, True), PieceInput(src_grid, 0.0, 1.0, 1080, 1920, True)],
            segments=[
                SegmentSpec(0.0, 1.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
                SegmentSpec(1.0, 2.0, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
            ],
            video_fx=VideoFx(effects=(), transitions=tuple(trs_blur)),
        ),
        tmp_path / "tr_blur_through",
    )

    def _grad_var(frame: np.ndarray) -> float:
        gray = frame[200:1000, 480:1000].mean(axis=2)
        dx = np.diff(gray, axis=1)
        dy = np.diff(gray, axis=0)
        return float(dx.var() + dy.var())

    blur_frames = {
        idx: f.copy()
        for idx, _pts, f in _iter_rgb_frames(out_blur, 1080, 1920)
        if idx in (frame_index(0.2), frame_index(1.0))
    }
    var_out = _grad_var(blur_frames[frame_index(0.2)])
    var_in = _grad_var(blur_frames[frame_index(1.0)])
    assert var_in < var_out * 0.4, f"blur_through gradient variance did not drop enough: {var_out:.1f} -> {var_in:.1f}"

    # 4) glitch increases R-B channel delta at j
    src_bar = _make_vertical_bar_source(tmp_path / "glitch_bar.mp4", 1.2)
    segs_glitch = [
        {"start": 0.0, "end": 1.0, "piece_index": 0},
        {"start": 1.0, "end": 2.0, "piece_index": 1, "transition": {"type": "glitch", "duration": 0.3}},
    ]
    trs_glitch = effective_transitions(segs_glitch, [])
    out_glitch = render_clip_v2(
        RenderSpec(
            pieces=[PieceInput(src_bar, 0.0, 1.0, 1080, 1920, True), PieceInput(src_bar, 0.0, 1.0, 1080, 1920, True)],
            segments=[
                SegmentSpec(0.0, 1.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
                SegmentSpec(1.0, 2.0, 1, "face_crop", {"x": 0.5, "zoom": 1.0}),
            ],
            video_fx=VideoFx(effects=(), transitions=tuple(trs_glitch)),
        ),
        tmp_path / "tr_glitch",
    )

    def _rb_delta(frame: np.ndarray) -> float:
        roi = frame[600:1300, 440:640].astype(np.float32)
        return float(np.abs(roi[:, :, 0] - roi[:, :, 2]).mean())

    glitch_frames = {
        idx: f.copy()
        for idx, _pts, f in _iter_rgb_frames(out_glitch, 1080, 1920)
        if idx in (frame_index(0.2), frame_index(1.0))
    }
    rb_out = _rb_delta(glitch_frames[frame_index(0.2)])
    rb_in = _rb_delta(glitch_frames[frame_index(1.0)])
    assert rb_in > rb_out + 10.0, f"glitch R-B channel delta did not increase at j: {rb_out:.2f} -> {rb_in:.2f}"

