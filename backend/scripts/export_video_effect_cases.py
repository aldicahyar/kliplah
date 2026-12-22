"""Generate shared/video_effect_cases.json fixture from video_effect_state (V15d Task 1)."""
from __future__ import annotations

import json
import math
from pathlib import Path

from app.core.config import REPO_DIR
from app.domain.video_effects import join_time, video_effect_state

OUT_PATH = REPO_DIR / "shared" / "video_effect_cases.json"
EPS = 0.0005
FRAME = 1.0 / 30.0


def _r6(val: float) -> float:
    return round(val, 6) + 0.0


def _case_samples(
    name: str,
    effects: list[dict],
    segments: list[dict],
    times: list[float],
) -> list[dict]:
    out: list[dict] = []
    seen: set[float] = set()
    for raw_t in times:
        t = round(raw_t, 6) + 0.0
        if t < 0 or t in seen:
            continue
        seen.add(t)
        st = video_effect_state(t, effects, segments)
        out.append(
            {
                "name": f"{name}__t_{t:.6f}",
                "t": t,
                "effects": effects,
                "segments": segments,
                "expected": {
                    "scale": _r6(st.scale),
                    "x0": _r6(st.x0),
                    "y0": _r6(st.y0),
                    "color": st.color,
                    "alpha": _r6(st.alpha),
                },
            }
        )
    return out


def build_cases() -> dict:
    cases: list[dict] = []

    # 1. smooth_mid: L=2.0, r=0.25, [1.0, 3.0], scale=1.3, center=(0.5, 0.5)
    smooth_eff = [
        {"id": "z1", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "smooth"}
    ]
    smooth_segs = [{"start": 0.0, "end": 4.0, "layout": "fit_blur", "params": {}}]
    cases.extend(
        _case_samples(
            "smooth_mid",
            smooth_eff,
            smooth_segs,
            [
                1.0 - EPS,
                1.0,
                1.0 + 0.125,
                1.25,
                2.0,
                2.75,
                2.75 + 0.125,
                3.0 - EPS,
                3.0,
                3.0 + EPS,
            ],
        )
    )

    # 2. smooth_short_block: L=0.3, r=0.15, [1.0, 1.3], scale=1.5
    short_eff = [
        {"id": "z2", "type": "zoom", "start": 1.0, "end": 1.3, "scale": 1.5, "x": 0.3, "y": 0.7, "motion": "smooth"}
    ]
    cases.extend(
        _case_samples(
            "smooth_short_block",
            short_eff,
            smooth_segs,
            [1.0 - EPS, 1.0, 1.075, 1.15, 1.225, 1.3 - EPS, 1.3, 1.3 + EPS],
        )
    )

    # 3. instant: [1.0, 2.0], scale=1.4
    inst_eff = [
        {"id": "z3", "type": "zoom", "start": 1.0, "end": 2.0, "scale": 1.4, "x": 0.5, "y": 0.5, "motion": "instant"}
    ]
    cases.extend(
        _case_samples(
            "instant",
            inst_eff,
            smooth_segs,
            [1.0 - EPS, 1.0, 1.5, 2.0 - EPS, 2.0, 2.0 + EPS],
        )
    )

    # 4. slow_edge_center: [1.0, 4.0], scale=1.6, center=(0.95, 0.05)
    slow_eff = [
        {"id": "z4", "type": "zoom", "start": 1.0, "end": 4.0, "scale": 1.6, "x": 0.95, "y": 0.05, "motion": "slow"}
    ]
    cases.extend(
        _case_samples(
            "slow_edge_center",
            slow_eff,
            [{"start": 0.0, "end": 5.0, "layout": "fit_blur", "params": {}}],
            [1.0 - EPS, 1.0, 1.75, 2.5, 3.25, 4.0 - EPS, 4.0, 4.0 + EPS],
        )
    )

    # 5. dip_black_on_off_grid_join: stored start=2.016 -> J=round(2.016*30)/30=2.0, d=0.4, h=0.2
    dip_segs = [
        {"start": 0.0, "end": 2.016, "layout": "fit_blur", "params": {}},
        {
            "start": 2.016,
            "end": 5.0,
            "layout": "fit_blur",
            "params": {},
            "transition": {"type": "dip_black", "duration": 0.4},
        },
    ]
    j_dip = join_time(2.016)
    cases.extend(
        _case_samples(
            "dip_black_on_off_grid_join",
            [],
            dip_segs,
            [
                j_dip - 0.2 - EPS,
                j_dip - 0.2,
                j_dip - 0.1,
                j_dip - FRAME,
                j_dip,
                j_dip + FRAME,
                j_dip + 0.1,
                j_dip + 0.2 - EPS,
                j_dip + 0.2,
                j_dip + 0.2 + EPS,
            ],
        )
    )

    # 6. flash: join=3.0, d=0.2, h=0.1
    flash_segs = [
        {"start": 0.0, "end": 3.0, "layout": "fit_blur", "params": {}},
        {
            "start": 3.0,
            "end": 6.0,
            "layout": "fit_blur",
            "params": {},
            "transition": {"type": "flash", "duration": 0.2},
        },
    ]
    cases.extend(
        _case_samples(
            "flash",
            [],
            flash_segs,
            [
                2.9 - EPS,
                2.9,
                2.95,
                3.0 - FRAME,
                3.0,
                3.0 + FRAME,
                3.05,
                3.1 - EPS,
                3.1,
                3.1 + EPS,
            ],
        )
    )

    # 7. zoom_through_outside_block: join=3.0 (d=0.4 -> [2.8, 3.2]), block=[0.5, 2.0]
    zt_out_eff = [
        {"id": "z5", "type": "zoom", "start": 0.5, "end": 2.0, "scale": 1.3, "x": 0.2, "y": 0.8, "motion": "instant"}
    ]
    zt_segs = [
        {"start": 0.0, "end": 3.0, "layout": "fit_blur", "params": {}},
        {
            "start": 3.0,
            "end": 6.0,
            "layout": "fit_blur",
            "params": {},
            "transition": {"type": "zoom_through", "duration": 0.4},
        },
    ]
    cases.extend(
        _case_samples(
            "zoom_through_outside_block",
            zt_out_eff,
            zt_segs,
            [2.8 - EPS, 2.8, 2.9, 3.0 - FRAME, 3.0, 3.0 + FRAME, 3.1, 3.2 - EPS, 3.2, 3.2 + EPS],
        )
    )

    # 8. zoom_through_crossing_block_start: join=3.0 (d=0.4 -> [2.8, 3.2]), block=[2.9, 4.5] center=(0.2, 0.8)
    zt_cross_eff = [
        {"id": "z6", "type": "zoom", "start": 2.9, "end": 4.5, "scale": 1.3, "x": 0.2, "y": 0.8, "motion": "smooth"}
    ]
    cases.extend(
        _case_samples(
            "zoom_through_crossing_block_start",
            zt_cross_eff,
            zt_segs,
            [
                2.8 - EPS,
                2.8,
                2.85,
                2.9 - EPS,
                2.9,
                2.95,
                3.0 - FRAME,
                3.0,
                3.0 + FRAME,
                3.1,
                3.15,
                3.2 - EPS,
                3.2,
                3.2 + EPS,
            ],
        )
    )

    # 9. adjacent_short_parts: 0.3s parts with transition duration 1.0 on both joins
    adj_segs = [
        {"start": 0.0, "end": 0.3, "layout": "fit_blur", "params": {}},
        {
            "start": 0.3,
            "end": 0.6,
            "layout": "fit_blur",
            "params": {},
            "transition": {"type": "dip_black", "duration": 1.0},
        },
        {
            "start": 0.6,
            "end": 0.9,
            "layout": "fit_blur",
            "params": {},
            "transition": {"type": "dip_white", "duration": 1.0},
        },
    ]
    cases.extend(
        _case_samples(
            "adjacent_short_parts",
            [],
            adj_segs,
            [
                0.15 - EPS,
                0.15,
                0.225,
                0.3 - FRAME,
                0.3,
                0.3 + FRAME,
                0.45 - EPS,
                0.45,
                0.45 + EPS,
                0.525,
                0.6 - FRAME,
                0.6,
                0.6 + FRAME,
                0.75 - EPS,
                0.75,
                0.75 + EPS,
            ],
        )
    )

    # 10. Hand-calculated .5 tie rounding cases (half_up_floor): 0.75*30=22.5->23, 2.15*30=64.5->65
    tie_075_segs = [
        {"start": 0.0, "end": 0.75, "layout": "fit_blur", "params": {}},
        {"start": 0.75, "end": 2.0, "layout": "fit_blur", "params": {}, "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    # J = 23/30, h = 0.2 -> at t = 23/30 alpha = 1.0; at t = 22/30 alpha = 1 - (1/30)/0.2 = 5/6
    cases.extend([
        {
            "name": "hand_tie_0_75__t_peak",
            "t": round(23.0 / 30.0, 9),
            "effects": [],
            "segments": tie_075_segs,
            "expected": {"scale": 1.0, "x0": 0.0, "y0": 0.0, "color": "#000000", "alpha": 1.0},
        },
        {
            "name": "hand_tie_0_75__t_left1frame",
            "t": round(22.0 / 30.0, 9),
            "effects": [],
            "segments": tie_075_segs,
            "expected": {"scale": 1.0, "x0": 0.0, "y0": 0.0, "color": "#000000", "alpha": _r6(5.0 / 6.0)},
        },
    ])
    tie_215_segs = [
        {"start": 0.0, "end": 2.15, "layout": "fit_blur", "params": {}},
        {"start": 2.15, "end": 4.0, "layout": "fit_blur", "params": {}, "transition": {"type": "dip_white", "duration": 0.4}},
    ]
    cases.append(
        {
            "name": "hand_tie_2_15__t_peak",
            "t": round(65.0 / 30.0, 9),
            "effects": [],
            "segments": tie_215_segs,
            "expected": {"scale": 1.0, "x0": 0.0, "y0": 0.0, "color": "#FFFFFF", "alpha": 1.0},
        }
    )

    # 11. Hand-calculated grid-aligned adjacent transitions (no overlap when off-grid bounds clamp to grid)
    # 0.29 -> 9/30 (0.30), 0.61 -> 18/30 (0.60); middle grid len = 0.30 -> h = 0.15 -> [0.15,0.45) and [0.45,0.75)
    off_adj_segs = [
        {"start": 0.0, "end": 0.29, "layout": "fit_blur", "params": {}},
        {"start": 0.29, "end": 0.61, "layout": "fit_blur", "params": {}, "transition": {"type": "dip_black", "duration": 1.0}},
        {"start": 0.61, "end": 1.2, "layout": "fit_blur", "params": {}, "transition": {"type": "dip_white", "duration": 1.0}},
    ]
    cases.extend([
        {
            "name": "hand_off_grid_adj__left_edge",
            "t": 0.447,
            "effects": [],
            "segments": off_adj_segs,
            "expected": {"scale": 1.0, "x0": 0.0, "y0": 0.0, "color": "#000000", "alpha": _r6((0.45 - 0.447) / 0.15)},
        },
        {
            "name": "hand_off_grid_adj__boundary",
            "t": 0.45,
            "effects": [],
            "segments": off_adj_segs,
            "expected": {"scale": 1.0, "x0": 0.0, "y0": 0.0, "color": None, "alpha": 0.0},
        },
        {
            "name": "hand_off_grid_adj__right_edge",
            "t": 0.453,
            "effects": [],
            "segments": off_adj_segs,
            "expected": {"scale": 1.0, "x0": 0.0, "y0": 0.0, "color": "#FFFFFF", "alpha": _r6((0.453 - 0.45) / 0.15)},
        },
    ])

    # 12. Hand-calculated zoom_through meeting two overlapping blocks (longest-overlap branch)
    # J=3.0, d=0.8 -> [2.6, 3.4]. Block A [2.4, 2.8] ov=0.2; Block B [3.1, 3.6] ov=0.3 -> center (0.8, 0.9) fixed!
    zt_two_eff = [
        {"id": "za", "type": "zoom", "start": 2.4, "end": 2.8, "scale": 1.2, "x": 0.2, "y": 0.2, "motion": "instant"},
        {"id": "zb", "type": "zoom", "start": 3.1, "end": 3.6, "scale": 1.3, "x": 0.8, "y": 0.9, "motion": "instant"},
    ]
    zt_two_segs = [
        {"start": 0.0, "end": 3.0, "layout": "fit_blur", "params": {}},
        {"start": 3.0, "end": 5.0, "layout": "fit_blur", "params": {}, "transition": {"type": "zoom_through", "duration": 0.8}},
    ]
    s_at_28 = 1.0 + 0.25 * (0.5 ** 3)  # 1.03125
    x0_28 = 1080.0 - 1080.0 / s_at_28  # 0.8*1080 > 1080 - 540/s -> clamped to right edge
    y0_28 = 1920.0 - 1920.0 / s_at_28  # 0.9*1920 > 1920 - 960/s -> clamped to bottom edge
    s_at_27 = 1.2 * (1.0 + 0.25 * (0.25 ** 3))  # 1.2046875 (inside Block A, STILL uses Block B's center 0.8, 0.9!)
    x0_27 = 1080.0 - 1080.0 / s_at_27  # 0.8*1080 - 540/s_at_27 = 415.75 > max_x0 -> clamped to right edge 183.501946
    y0_27 = 1920.0 - 1920.0 / s_at_27
    cases.extend([
        {
            "name": "hand_zt_longest_overlap__t_2_7_inside_A",
            "t": 2.7,
            "effects": zt_two_eff,
            "segments": zt_two_segs,
            "expected": {"scale": _r6(s_at_27), "x0": _r6(x0_27), "y0": _r6(y0_27), "color": None, "alpha": 0.0},
        },
        {
            "name": "hand_zt_longest_overlap__t_2_8_midpoint",
            "t": 2.8,
            "effects": zt_two_eff,
            "segments": zt_two_segs,
            "expected": {"scale": _r6(s_at_28), "x0": _r6(x0_28), "y0": _r6(y0_28), "color": None, "alpha": 0.0},
        },
    ])

    # 13. Pan cases (V15e Task 1): pan_smooth, pan_near_edge, pan_zoom_through_inside, pan_zoom_through_nearest
    pan_smooth_eff = [
        {
            "id": "zp1",
            "type": "zoom",
            "start": 1.0,
            "end": 3.0,
            "scale": 1.4,
            "x": 0.3,
            "y": 0.5,
            "end_x": 0.7,
            "end_y": 0.5,
            "motion": "smooth",
        }
    ]
    cases.extend(
        _case_samples(
            "pan_smooth",
            pan_smooth_eff,
            smooth_segs,
            [1.0 - EPS, 1.0, 1.5, 2.0, 2.5, 3.0 - EPS, 3.0],
        )
    )

    pan_edge_eff = [
        {
            "id": "zp2",
            "type": "zoom",
            "start": 1.0,
            "end": 3.0,
            "scale": 1.6,
            "x": 0.5,
            "y": 0.5,
            "end_x": 0.98,
            "end_y": 0.02,
            "motion": "slow",
        }
    ]
    cases.extend(
        _case_samples(
            "pan_near_edge",
            pan_edge_eff,
            smooth_segs,
            [1.0, 1.5, 2.0, 2.5, 2.999],
        )
    )

    pan_zt_inside_eff = [
        {
            "id": "zp3",
            "type": "zoom",
            "start": 2.0,
            "end": 4.0,
            "scale": 1.3,
            "x": 0.2,
            "y": 0.3,
            "end_x": 0.8,
            "end_y": 0.7,
            "motion": "instant",
        }
    ]
    cases.extend(
        _case_samples(
            "pan_zoom_through_inside",
            pan_zt_inside_eff,
            zt_segs,
            [2.8, 2.9, 3.0, 3.1, 3.199],
        )
    )

    pan_zt_nearest_eff = [
        {
            "id": "zp4",
            "type": "zoom",
            "start": 3.1,
            "end": 4.1,
            "scale": 1.3,
            "x": 0.2,
            "y": 0.2,
            "end_x": 0.8,
            "end_y": 0.8,
            "motion": "instant",
        }
    ]
    cases.extend(
        _case_samples(
            "pan_zoom_through_nearest",
            pan_zt_nearest_eff,
            zt_segs,
            [2.8, 2.9, 3.0, 3.1, 3.199],
        )
    )

    return {
        "tolerance": 1e-6,
        "anchors": {
            "easeInOutSine_0_25": 0.5 - math.cos(math.pi * 0.25) / 2.0,
            "easeInCubic_0_5": 0.125,
            "easeOutCubic_0_5": 0.875,
            "smooth_scale_at_half_ramp": 1.0 + 0.3 * 0.875,
            "pan_smooth_mid_cx": 0.5,
            "pan_smooth_mid_cy": 0.5,
        },
        "cases": cases,
    }


def main() -> None:
    payload = build_cases()
    OUT_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
