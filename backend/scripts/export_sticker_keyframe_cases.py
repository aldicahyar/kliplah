"""Generate shared/sticker_keyframe_cases.json fixture from sticker_state (V15e Task 1)."""
from __future__ import annotations

import json

from app.core.config import REPO_DIR
from app.domain.sticker_keyframes import sticker_state

OUT_PATH = REPO_DIR / "shared" / "sticker_keyframe_cases.json"
EPS = 0.0005


def _r6(val: float) -> float:
    return round(val, 6) + 0.0


def _sample_case(name: str, overlay: dict, times: list[float]) -> list[dict]:
    out: list[dict] = []
    seen: set[float] = set()
    for raw_t in times:
        t = round(raw_t, 6) + 0.0
        if t in seen:
            continue
        seen.add(t)
        st = sticker_state(overlay, t)
        out.append(
            {
                "name": f"{name}__t_{t:.6f}",
                "t": t,
                "overlay": overlay,
                "expected": {
                    "cx_px": _r6(st.cx_px),
                    "cy_px": _r6(st.cy_px),
                    "size_px": _r6(st.size_px),
                    "opacity": _r6(st.opacity),
                },
            }
        )
    return out


def _base_sticker(start: float, end: float, kfs: list[dict], *, size: int = 200, opacity: float = 1.0, anim: dict | None = None) -> dict:
    style: dict = {"size": size, "opacity": opacity, "keyframes": kfs}
    if anim is not None:
        style["animation"] = anim
    return {
        "id": "stk1",
        "type": "sticker",
        "start": start,
        "end": end,
        "x": 0.5,
        "y": 0.5,
        "rotation": 0.0,
        "source": {"kind": "emoji", "emoji": "😀"},
        "style": style,
    }


def _times_for(start: float, end: float, kfs: list[dict]) -> list[float]:
    pts = [start, end]
    abs_ts = sorted(start + float(k["t"]) for k in kfs)
    for t in abs_ts:
        pts.extend([t - EPS, t, t + EPS])
    for a, b in zip(abs_ts, abs_ts[1:]):
        pts.append((a + b) / 2.0)
    return pts


def build_cases() -> dict:
    cases: list[dict] = []

    # 1. two_kf_linear
    kfs_lin = [
        {"t": 0.0, "x": 0.2, "y": 0.3, "scale": 0.5, "opacity": 1.0, "ease": "linear"},
        {"t": 2.0, "x": 0.8, "y": 0.7, "scale": 1.5, "opacity": 0.5, "ease": "linear"},
    ]
    ov_lin = _base_sticker(1.0, 3.0, kfs_lin)
    cases.extend(_sample_case("two_kf_linear", ov_lin, _times_for(1.0, 3.0, kfs_lin)))

    # 2. two_kf_smooth (user example: x 0.2 -> 0.8, scale 0.6 -> 1.4)
    kfs_smooth = [
        {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 0.6, "opacity": 1.0, "ease": "easeInOutSine"},
        {"t": 2.0, "x": 0.8, "y": 0.5, "scale": 1.4, "opacity": 1.0, "ease": "easeInOutSine"},
    ]
    ov_smooth = _base_sticker(1.0, 3.0, kfs_smooth)
    cases.extend(_sample_case("two_kf_smooth", ov_smooth, _times_for(1.0, 3.0, kfs_smooth)))

    # 3. single_kf
    kfs_single = [
        {"t": 0.5, "x": 0.25, "y": 0.75, "scale": 1.2, "opacity": 0.8, "ease": "easeInOutSine"},
    ]
    ov_single = _base_sticker(1.0, 3.0, kfs_single)
    cases.extend(_sample_case("single_kf", ov_single, _times_for(1.0, 3.0, kfs_single)))

    # 4. before_first_after_last
    kfs_hold = [
        {"t": 0.5, "x": 0.3, "y": 0.4, "scale": 0.8, "opacity": 0.6, "ease": "easeInOutSine"},
        {"t": 1.5, "x": 0.7, "y": 0.6, "scale": 1.5, "opacity": 1.0, "ease": "linear"},
    ]
    ov_hold = _base_sticker(1.0, 3.0, kfs_hold)
    cases.extend(_sample_case("before_first_after_last", ov_hold, _times_for(1.0, 3.0, kfs_hold)))

    # 5. kf_outside_block_after_trim (t0 = -0.5)
    kfs_trim = [
        {"t": -0.5, "x": 0.1, "y": 0.5, "scale": 0.5, "opacity": 0.4, "ease": "linear"},
        {"t": 1.5, "x": 0.9, "y": 0.5, "scale": 1.5, "opacity": 1.0, "ease": "linear"},
    ]
    ov_trim = _base_sticker(1.0, 3.0, kfs_trim)
    cases.extend(_sample_case("kf_outside_block_after_trim", ov_trim, [1.0, 1.0 + EPS, 1.5, 2.0, 2.5 - EPS, 2.5, 3.0]))

    # 6. stack_pop_in_fade_out
    kfs_stack = [
        {"t": 0.0, "x": 0.2, "y": 0.4, "scale": 0.8, "opacity": 1.0, "ease": "linear"},
        {"t": 1.0, "x": 0.5, "y": 0.5, "scale": 1.2, "opacity": 0.5, "ease": "easeInOutSine"},
        {"t": 2.0, "x": 0.8, "y": 0.6, "scale": 1.6, "opacity": 0.9, "ease": "easeInOutSine"},
    ]
    ov_stack = _base_sticker(1.0, 3.0, kfs_stack, opacity=0.9, anim={"in": "pop", "out": "fade"})
    cases.extend(_sample_case("stack_pop_in_fade_out", ov_stack, [1.0, 1.05, 1.1, 1.2, 1.5, 2.0, 2.5, 2.8, 2.9, 2.999, 3.0]))

    # 7. opacity_ramp
    kfs_op = [
        {"t": 0.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 0.0, "ease": "easeInOutSine"},
        {"t": 1.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
        {"t": 2.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 0.2, "ease": "linear"},
    ]
    ov_op = _base_sticker(0.5, 2.5, kfs_op, opacity=0.8)
    cases.extend(_sample_case("opacity_ramp", ov_op, _times_for(0.5, 2.5, kfs_op)))

    # 8. off_grid_start (start=1.016)
    kfs_off = [
        {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 0.7, "opacity": 1.0, "ease": "linear"},
        {"t": 1.0, "x": 0.8, "y": 0.5, "scale": 1.3, "opacity": 0.4, "ease": "easeInOutSine"},
        {"t": 2.0, "x": 0.4, "y": 0.3, "scale": 1.0, "opacity": 0.9, "ease": "easeInOutSine"},
    ]
    ov_off = _base_sticker(1.016, 3.016, kfs_off, anim={"in": "pop", "out": "fade"})
    cases.extend(_sample_case("off_grid_start", ov_off, _times_for(1.016, 3.016, kfs_off)))

    return {
        "tolerance": 1e-6,
        "anchors": {
            "easeInOutSine_0_5": 0.5,
            "two_kf_smooth_mid_x": 0.5,
            "two_kf_smooth_mid_scale": 1.0,
        },
        "cases": cases,
    }


def main() -> None:
    payload = build_cases()
    OUT_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
