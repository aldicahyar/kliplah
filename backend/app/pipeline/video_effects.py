"""FFmpeg filtergraph builders for V15d zoom blocks and transitions."""
from __future__ import annotations

import ast
import math
import operator
from dataclasses import dataclass
from typing import TYPE_CHECKING

from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.video_effects import (
    CRASH_RAMP_MAX_FRAC,
    FPS,
    PAN_CURVE,
    TABLE,
    ZOOM_THROUGH_TYPES,
    JoinTransition,
    frame_index,
    has_zoom_pan,
)
from app.pipeline.sticker_anim import ease_ff_expr as _ease_expr
from app.pipeline.sticker_anim import fmt_ff_num as _fmt

if TYPE_CHECKING:
    from app.pipeline.render_v2 import VideoFx

SLICE_FRAME_EPS_S = 1e-6
# Matches domain/video_effects.py _ALPHA_EPS; kept literal because _fmt (.6f) rounds 1e-9 to 0.
ALPHA_EPS_EXPR = "0.000000001"
COLOR_SLICE_TAIL_PAD_S = 0.1
UNBOUNDED_COLOR_DUR_S = 60
BLUR_GBLUR_STEPS = 2
GLITCH_BASE_WIDTH_PX = 360
GLITCH_MIN_SHIFT_PX = 2
# Disjoint sub-windows inside [-h, +h] keep alternating shifts from canceling at t=j.
GLITCH_PULSES: tuple[tuple[float, float, int, float], ...] = (
    (-0.92, -0.52, 1, 0.6),
    (-0.42, 0.10, -1, 1.0),
    (0.20, 0.56, 1, 1.0),
    (0.64, 0.98, -1, 0.6),
)
SCALE_TR_TYPES: frozenset[str] = ZOOM_THROUGH_TYPES | frozenset({"blur_through"})
_TRANSITION_SLICE_KINDS: dict[str, tuple[str, ...]] = {
    "zoom_through": ("zoom",),
    "flash_zoom": ("zoom", "color"),
    "blur_through": ("zoom", "blur"),
    "glitch": ("glitch", "color"),
}

_EVAL_FUNCS = {
    "abs": abs,
    "clip": lambda x, lo, hi: max(lo, min(hi, x)),
    "lt": lambda a, b: 1.0 if a < b else 0.0,
    "lte": lambda a, b: 1.0 if a <= b else 0.0,
    "gt": lambda a, b: 1.0 if a > b else 0.0,
    "gte": lambda a, b: 1.0 if a >= b else 0.0,
    "between": lambda x, a, b: 1.0 if a <= x <= b else 0.0,
    "pow": lambda a, b: a**b,
    "round": lambda a: math.copysign(math.floor(abs(a) + 0.5), a),
    "trunc": lambda a: float(math.trunc(a)),
    "max": lambda *xs: max(xs),
    "min": lambda *xs: min(xs),
    "cos": lambda a: math.cos(a),
}
_BINOPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}
_UNOPS = {ast.UAdd: operator.pos, ast.USub: operator.neg}


def eval_effect_expr(expr: str, t: float) -> float:
    """Evaluate a generated ffmpeg arithmetic expression at clip time ``t`` (for unit tests)."""
    node = ast.parse(expr.replace("if(", "_ff_if("), mode="eval").body
    env = {"t": float(t), "T": float(t), "PI": math.pi}

    def ev(n: ast.AST) -> float:
        if isinstance(n, ast.Constant):
            return float(n.value)
        if isinstance(n, ast.Name):
            return float(env[n.id])
        if isinstance(n, ast.UnaryOp):
            return _UNOPS[type(n.op)](ev(n.operand))
        if isinstance(n, ast.BinOp):
            return _BINOPS[type(n.op)](ev(n.left), ev(n.right))
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name):
            fn = n.func.id
            if fn == "_ff_if":
                return ev(n.args[1]) if ev(n.args[0]) != 0.0 else ev(n.args[2])
            return float(_EVAL_FUNCS[fn](*[ev(a) for a in n.args]))
        raise AssertionError(f"Unsupported AST node: {ast.dump(n)}")

    return ev(node)


def _fold_max(terms: list[str]) -> str:
    acc = terms[0]
    for term in terms[1:]:
        acc = f"max({acc},{term})"
    return acc


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    raw = hex_color.lstrip("#")
    if len(raw) != 6:
        raise ValueError(f"Warna heksadesimal tidak valid: '{hex_color}'.")
    return (int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16))


def _zoom_out_scale_expr(t0: float, length: float, s: float, time_var: str) -> str:
    curve = str(TABLE["zoom"]["curves"]["zoom_out"])
    e_out = _ease_expr(curve, f"({time_var}-{_fmt(t0)})/{_fmt(length)}")
    return f"({_fmt(s)}+{_fmt(1.0 - s)}*{e_out})"


def _breathe_scale_expr(t0: float, length: float, s: float, time_var: str) -> str:
    curve = str(TABLE["zoom"]["curves"]["breathe"])
    half = length / 2.0
    t_mid = t0 + half
    e_in = _ease_expr(curve, f"({time_var}-{_fmt(t0)})/{_fmt(half)}")
    e_out = _ease_expr(curve, f"({time_var}-{_fmt(t_mid)})/{_fmt(half)}")
    s_in = f"(1+{_fmt(s - 1.0)}*{e_in})"
    s_out = f"({_fmt(s)}+{_fmt(1.0 - s)}*{e_out})"
    return f"if(lt({time_var},{_fmt(t_mid)}),{s_in},{s_out})"


def _crash_scale_expr(t0: float, t1: float, length: float, s: float, time_var: str) -> str:
    crash = TABLE["zoom"]["crash"]
    scale_max = float(TABLE["zoom"]["scale_max"])
    r_in = min(float(crash["ramp_in"]), length * CRASH_RAMP_MAX_FRAC)
    r_out = min(float(crash["ramp_out"]), length * CRASH_RAMP_MAX_FRAC)
    r_settle = min(float(crash["settle"]), max(0.0, length - r_in - r_out))
    s_peak = min(scale_max, 1.0 + (s - 1.0) * float(crash["overshoot"]))

    tail = _fmt(s)
    if r_out > 0.0:
        e_out = _ease_expr(str(crash["curve_out"]), f"({time_var}-{_fmt(t1 - r_out)})/{_fmt(r_out)}")
        s_out = f"({_fmt(s)}+{_fmt(1.0 - s)}*{e_out})"
        tail = f"if(gt({time_var},{_fmt(t1 - r_out)}),{s_out},{tail})"
    if r_settle > 0.0:
        e_settle = _ease_expr(str(crash["curve_settle"]), f"({time_var}-{_fmt(t0 + r_in)})/{_fmt(r_settle)}")
        s_settle = f"({_fmt(s_peak)}+{_fmt(s - s_peak)}*{e_settle})"
        tail = f"if(lt({time_var},{_fmt(t0 + r_in + r_settle)}),{s_settle},{tail})"
    if r_in > 0.0:
        e_in = _ease_expr(str(crash["curve_in"]), f"({time_var}-{_fmt(t0)})/{_fmt(r_in)}")
        s_in = f"(1+{_fmt(s_peak - 1.0)}*{e_in})"
        tail = f"if(lt({time_var},{_fmt(t0 + r_in)}),{s_in},{tail})"
    return tail


def _pulse_scale_expr(t0: float, length: float, s: float, time_var: str) -> str:
    curves = TABLE["zoom"]["curves"]
    peak_at = float(TABLE["zoom"]["pulse"]["peak_at"])
    t_peak = t0 + length * peak_at
    e_in = _ease_expr(str(curves["pulse_in"]), f"({time_var}-{_fmt(t0)})/{_fmt(length * peak_at)}")
    e_out = _ease_expr(str(curves["pulse_out"]), f"({time_var}-{_fmt(t_peak)})/{_fmt(length * (1.0 - peak_at))}")
    s_in = f"(1+{_fmt(s - 1.0)}*{e_in})"
    s_out = f"({_fmt(s)}+{_fmt(1.0 - s)}*{e_out})"
    return f"if(lt({time_var},{_fmt(t_peak)}),{s_in},{s_out})"


def _block_scale_expr(eff: dict, time_var: str = "t") -> str:
    t0 = float(eff["start"])
    t1 = float(eff["end"])
    length = t1 - t0
    s = float(eff["scale"])
    motion = eff["motion"]
    if motion == "instant" or length <= 0.0:
        return _fmt(s)
    curves = TABLE["zoom"]["curves"]
    if motion == "smooth":
        r = min(float(TABLE["zoom"]["smooth_ramp"]), length / 2.0)
        if r <= 0.0:
            return _fmt(s)
        e_in = _ease_expr(curves["smooth_in"], f"({time_var}-{_fmt(t0)})/{_fmt(r)}")
        e_out = _ease_expr(curves["smooth_out"], f"({time_var}-{_fmt(t1 - r)})/{_fmt(r)}")
        s_in = f"(1+{_fmt(s - 1)}*{e_in})"
        s_out = f"({_fmt(s)}+{_fmt(1 - s)}*{e_out})"
        return f"if(lt({time_var},{_fmt(t0 + r)}),{s_in},if(gt({time_var},{_fmt(t1 - r)}),{s_out},{_fmt(s)}))"
    if motion == "slow":
        e_slow = _ease_expr(curves["slow"], f"({time_var}-{_fmt(t0)})/{_fmt(length)}")
        return f"(1+{_fmt(s - 1)}*{e_slow})"
    if motion == "zoom_out":
        return _zoom_out_scale_expr(t0, length, s, time_var)
    if motion == "breathe":
        return _breathe_scale_expr(t0, length, s, time_var)
    if motion == "crash":
        return _crash_scale_expr(t0, t1, length, s, time_var)
    if motion == "pulse":
        return _pulse_scale_expr(t0, length, s, time_var)
    raise ValueError(f"Gerak zoom '{motion}' tidak dikenal.")


def _zt_scale_expr(tr: JoinTransition, time_var: str = "t") -> str:
    zt_max = float(TABLE["transition"]["zoom_through_scale"])
    zt_curves = TABLE["transition"]["zoom_through_curves"]
    t_lo = tr.j - tr.h
    e_in = _ease_expr(zt_curves["in"], f"({time_var}-{_fmt(t_lo)})/{_fmt(tr.h)}")
    e_out = _ease_expr(zt_curves["out"], f"({time_var}-{_fmt(tr.j)})/{_fmt(tr.h)}")
    z_in = f"(1+{_fmt(zt_max - 1)}*{e_in})"
    z_out = f"({_fmt(zt_max)}+{_fmt(1 - zt_max)}*{e_out})"
    return f"if(lt({time_var},{_fmt(tr.j)}),{z_in},{z_out})"


def _blur_envelope_raw(tr: JoinTransition, time_var: str) -> str:
    bt = TABLE["transition"]["blur_through"]
    t_lo = tr.j - tr.h
    e_in = _ease_expr(str(bt["curve_in"]), f"({time_var}-{_fmt(t_lo)})/{_fmt(tr.h)}")
    e_out = _ease_expr(str(bt["curve_out"]), f"({time_var}-{_fmt(tr.j)})/{_fmt(tr.h)}")
    return f"if(lt({time_var},{_fmt(tr.j)}),{e_in},1-{e_out})"


def _tr_scale_expr(tr: JoinTransition, time_var: str = "t") -> str:
    if tr.type in ZOOM_THROUGH_TYPES:
        return _zt_scale_expr(tr, time_var)
    if tr.type == "blur_through":
        scale_max = float(TABLE["transition"]["blur_through"]["scale_max"])
        env = _blur_envelope_raw(tr, time_var)
        return f"(1+({env})*{_fmt(scale_max - 1.0)})"
    raise ValueError(f"Transisi '{tr.type}' tidak memiliki ekspresi skala.")


def _frame_gate(start_s: float, end_s: float) -> tuple[float, float]:
    """Return half-frame-shifted time boundaries matching ``_build_slices`` under ``t = n * (1/fps)``."""
    f0 = math.ceil(float(start_s) * FPS - SLICE_FRAME_EPS_S)
    f1 = math.ceil(float(end_s) * FPS - SLICE_FRAME_EPS_S)
    return (f0 - 0.5) / FPS, (f1 - 0.5) / FPS


def _block_center_expr(eff: dict, axis: str, time_var: str = "t") -> str:
    a_val = float(eff[axis])
    if not has_zoom_pan(eff):
        return _fmt(a_val)
    end_key = "end_x" if axis == "x" else "end_y"
    delta = float(eff[end_key]) - a_val
    if abs(delta) <= 1e-9:
        return _fmt(a_val)
    t0 = float(eff["start"])
    t1 = float(eff["end"])
    length = t1 - t0
    if length <= 0.0:
        return _fmt(a_val)
    e_pan = _ease_expr(PAN_CURVE, f"({time_var}-{_fmt(t0)})/{_fmt(length)}")
    return f"({_fmt(a_val)}+{_fmt(delta)}*{e_pan})"


def _zoom_exprs_subset(
    effects: tuple[dict, ...],
    zts: tuple[JoinTransition, ...],
    canvas: Canvas,
    time_var: str = "t",
    *,
    use_frame_gate: bool = True,
) -> tuple[str, str, str] | None:
    zoom_blocks = [e for e in effects if e.get("type", "zoom") == "zoom"]
    if not zoom_blocks and not zts:
        return None

    def _bounds(t0: float, t1: float) -> tuple[float, float]:
        if use_frame_gate:
            return _frame_gate(t0, t1)
        return (t0 - SLICE_FRAME_EPS_S, t1 - SLICE_FRAME_EPS_S)

    b_expr = "1"
    for eff in reversed(zoom_blocks):
        g0, g1 = _bounds(float(eff["start"]), float(eff["end"]))
        b_expr = f"if(gte({time_var},{_fmt(g0)})*lt({time_var},{_fmt(g1)}),{_block_scale_expr(eff, time_var)},{b_expr})"

    zt_expr = "1"
    if len(zts) == 1:
        tr = zts[0]
        g0, g1 = _bounds(tr.j - tr.h, tr.j + tr.h)
        zt_expr = f"if(gte({time_var},{_fmt(g0)})*lt({time_var},{_fmt(g1)}),{_tr_scale_expr(tr, time_var)},1)"
    elif len(zts) > 1:
        zt_terms = []
        for tr in zts:
            g0, g1 = _bounds(tr.j - tr.h, tr.j + tr.h)
            zt_terms.append(f"(if(gte({time_var},{_fmt(g0)})*lt({time_var},{_fmt(g1)}),{_tr_scale_expr(tr, time_var)},1))")
        zt_expr = "*".join(zt_terms)

    if zoom_blocks and zts:
        s_expr = f"({b_expr})*({zt_expr})"
    elif zoom_blocks:
        s_expr = b_expr
    else:
        s_expr = zt_expr

    cx_expr = "0.5"
    cy_expr = "0.5"
    for eff in reversed(zoom_blocks):
        g0, g1 = _bounds(float(eff["start"]), float(eff["end"]))
        cond = f"gte({time_var},{_fmt(g0)})*lt({time_var},{_fmt(g1)})"
        cx_expr = f"if({cond},{_block_center_expr(eff, 'x', time_var)},{cx_expr})"
        cy_expr = f"if({cond},{_block_center_expr(eff, 'y', time_var)},{cy_expr})"
    for tr in reversed(zts):
        if tr.type not in ZOOM_THROUGH_TYPES:
            continue
        g0, g1 = _bounds(tr.j - tr.h, tr.j + tr.h)
        cond = f"gte({time_var},{_fmt(g0)})*lt({time_var},{_fmt(g1)})"
        cx_expr = f"if({cond},{_fmt(tr.center[0])},{cx_expr})"
        cy_expr = f"if({cond},{_fmt(tr.center[1])},{cy_expr})"

    w, h = canvas.width, canvas.height
    x_expr = f"clip(({cx_expr})*{w}-{canvas.center_x}/({s_expr}),0,{w}-{w}/({s_expr}))"
    y_expr = f"clip(({cy_expr})*{h}-{canvas.center_y}/({s_expr}),0,{h}-{h}/({s_expr}))"
    return s_expr, x_expr, y_expr


def zoom_exprs(fx: "VideoFx", canvas: Canvas = DEFAULT_CANVAS) -> tuple[str, str, str] | None:
    """Build clip-time ffmpeg expressions ``(S(t), X(t), Y(t))`` matching ``video_effect_state``."""
    scale_trs = tuple(tr for tr in fx.transitions if tr.type in SCALE_TR_TYPES)
    return _zoom_exprs_subset(fx.effects, scale_trs, canvas, time_var="t", use_frame_gate=False)


@dataclass(frozen=True)
class _Slice:
    f0: int
    f1: int | None
    zoom: bool
    color_trs: tuple[JoinTransition, ...]
    blur_trs: tuple[JoinTransition, ...] = ()
    glitch_trs: tuple[JoinTransition, ...] = ()


def _collect_slice_events(
    fx: "VideoFx",
    n_base: int,
    n_end: int | None,
) -> list[tuple[int, int, str, JoinTransition | None]]:
    events: list[tuple[int, int, str, JoinTransition | None]] = []
    spans: list[tuple[float, float, str, JoinTransition | None]] = [
        (float(eff["start"]), float(eff["end"]), "zoom", None)
        for eff in fx.effects
        if eff.get("type", "zoom") == "zoom"
    ]
    for tr in fx.transitions:
        for kind in _TRANSITION_SLICE_KINDS.get(tr.type, ("color",)):
            spans.append((tr.j - tr.h, tr.j + tr.h, kind, tr))

    for t0, t1, kind, tr in spans:
        f0 = max(n_base, math.ceil(t0 * FPS - SLICE_FRAME_EPS_S))
        f1 = math.ceil(t1 * FPS - SLICE_FRAME_EPS_S)
        if n_end is not None:
            f1 = min(n_end, f1)
        if f1 > f0:
            events.append((f0, f1, kind, tr))
    return events


def _merge_adjacent_slices(raw_slices: list[_Slice]) -> list[_Slice]:
    merged: list[_Slice] = []
    for sl in raw_slices:
        if (
            merged
            and merged[-1].f1 == sl.f0
            and merged[-1].zoom == sl.zoom
            and merged[-1].color_trs == sl.color_trs
            and merged[-1].blur_trs == sl.blur_trs
            and merged[-1].glitch_trs == sl.glitch_trs
        ):
            merged[-1] = _Slice(
                f0=merged[-1].f0,
                f1=sl.f1,
                zoom=sl.zoom,
                color_trs=sl.color_trs,
                blur_trs=sl.blur_trs,
                glitch_trs=sl.glitch_trs,
            )
        else:
            merged.append(sl)
    return merged


def _build_slices(
    fx: "VideoFx",
    n_base: int,
    n_end: int | None,
) -> list[_Slice]:
    events = _collect_slice_events(fx, n_base, n_end)
    if not events:
        return [_Slice(f0=n_base, f1=n_end, zoom=False, color_trs=())]

    pts: set[int] = {n_base}
    if n_end is not None:
        pts.add(n_end)
    for f0, f1, _, _ in events:
        pts.add(f0)
        pts.add(f1)
    sorted_pts = sorted(pts)

    raw_slices: list[_Slice] = []
    for a, b in zip(sorted_pts, sorted_pts[1:]):
        if b <= a:
            continue
        has_zoom = any(kind == "zoom" and f0 <= a and b <= f1 for f0, f1, kind, _ in events)
        c_trs = tuple(tr for f0, f1, kind, tr in events if kind == "color" and tr is not None and f0 <= a and b <= f1)
        b_trs = tuple(tr for f0, f1, kind, tr in events if kind == "blur" and tr is not None and f0 <= a and b <= f1)
        g_trs = tuple(tr for f0, f1, kind, tr in events if kind == "glitch" and tr is not None and f0 <= a and b <= f1)
        raw_slices.append(_Slice(f0=a, f1=b, zoom=has_zoom, color_trs=c_trs, blur_trs=b_trs, glitch_trs=g_trs))

    if n_end is None:
        raw_slices.append(_Slice(f0=sorted_pts[-1], f1=None, zoom=False, color_trs=()))
    return _merge_adjacent_slices(raw_slices)


def _triangle_alpha_raw(tr: JoinTransition, time_var: str) -> str:
    lo = _fmt(tr.j - tr.h)
    mid = _fmt(tr.j)
    h_s = _fmt(tr.h)
    up = f"clip(({time_var}-{lo})/{h_s},0,1)"
    down = f"clip(1-({time_var}-{mid})/{h_s},0,1)"
    return f"if(lt({time_var},{mid}),{up},{down})"


def _double_flash_alpha_raw(tr: JoinTransition, time_var: str) -> str:
    peak_terms: list[str] = []
    for peak in TABLE["transition"]["double_flash_peaks"]:
        pk_half = float(peak["half_frac"]) * tr.h
        if pk_half <= 0.0:
            continue
        pk_center = tr.j + float(peak["offset_frac"]) * tr.h
        amp = float(peak["amp"])
        peak_terms.append(f"max(0,1-abs({time_var}-{_fmt(pk_center)})/{_fmt(pk_half)})*{_fmt(amp)}")
    return _fold_max(peak_terms) if peak_terms else "0"


def _dip_snap_alpha_raw(tr: JoinTransition, time_var: str) -> str:
    tr_cfg = TABLE["transition"]
    cut_start = tr.j - tr.h * float(tr_cfg["dip_snap_cut_frac"])
    mid = _fmt(tr.j)
    h_s = _fmt(tr.h)
    e_out = _ease_expr(str(tr_cfg["dip_snap_curve"]), f"({time_var}-{mid})/{h_s}")
    return f"if(lt({time_var},{_fmt(cut_start)}),0,if(lt({time_var},{mid}),1,clip(1-{e_out},0,1)))"


def _transition_alpha_expr(tr: JoinTransition, time_var: str = "T") -> str:
    tr_cfg = TABLE["transition"]
    if tr.type == "double_flash":
        raw = _double_flash_alpha_raw(tr, time_var)
    elif tr.type == "dip_snap":
        raw = _dip_snap_alpha_raw(tr, time_var)
    elif tr.type == "flash_zoom":
        raw = f"({_triangle_alpha_raw(tr, time_var)})*{_fmt(float(tr_cfg['flash_zoom_alpha_peak']))}"
    elif tr.type == "warm_flash":
        raw = f"({_triangle_alpha_raw(tr, time_var)})*{_fmt(float(tr_cfg['warm_flash_alpha_peak']))}"
    elif tr.type == "glitch":
        g_cfg = tr_cfg["glitch"]
        tri = _triangle_alpha_raw(tr, time_var)
        raw = f"if(gt({tri},{_fmt(float(g_cfg['flash_threshold']))}),{_fmt(float(g_cfg['flash_alpha']))},0)"
    else:
        raw = _triangle_alpha_raw(tr, time_var)
    g0, g1 = _frame_gate(tr.j - tr.h, tr.j + tr.h)
    return f"if(gte({time_var},{_fmt(g0)})*lt({time_var},{_fmt(g1)}),{raw},0)"


def _slice_pad_dur(f0: int, f1: int | None) -> str:
    return _fmt(((f1 - f0) / FPS) + COLOR_SLICE_TAIL_PAD_S) if f1 is not None else str(UNBOUNDED_COLOR_DUR_S)


def _dominant_color_channel_exprs(
    color_trs: tuple[JoinTransition, ...],
    alpha_terms: list[str],
    colors: dict[str, str],
) -> tuple[str, str, str]:
    """Select RGB by highest active alpha (> 1e-9), breaking ties to the later transition."""
    r_e = g_e = b_e = "0"
    for i, tr in enumerate(color_trs):
        r_v, g_v, b_v = _hex_to_rgb(str(colors[tr.type]))
        cur_a = alpha_terms[i]
        cond = f"gt({cur_a},{ALPHA_EPS_EXPR})"
        if i > 0:
            cond = f"{cond}*gte({cur_a},{_fold_max(alpha_terms[:i])})"
        r_e = f"if({cond},{r_v},{r_e})"
        g_e = f"if({cond},{g_v},{g_e})"
        b_e = f"if({cond},{b_v},{b_e})"
    return r_e, g_e, b_e


def _color_overlay_chain(
    ov_label: str,
    f0: int,
    f1: int | None,
    color_trs: tuple[JoinTransition, ...],
    canvas: Canvas,
) -> str:
    colors = TABLE["transition"]["colors"]
    dur_s = _slice_pad_dur(f0, f1)
    alpha_terms = [_transition_alpha_expr(tr, "T") for tr in color_trs]
    alpha_expr = _fold_max(alpha_terms)
    unique_hex = {str(colors[tr.type]) for tr in color_trs}

    if len(unique_hex) == 1:
        only_hex = next(iter(unique_hex))
        base_hex = f"0x{only_hex.lstrip('#')}"
        r_v, g_v, b_v = _hex_to_rgb(only_hex)
        r_e, g_e, b_e = str(r_v), str(g_v), str(b_v)
    else:
        base_hex = "0x000000"
        r_e, g_e, b_e = _dominant_color_channel_exprs(color_trs, alpha_terms, colors)

    return (
        f"color=c={base_hex}:s=2x2:r={FPS}:d={dur_s},format=rgba,"
        f"settb=1/{FPS},setpts=N+{f0},"
        f"geq=r='{r_e}':g='{g_e}':b='{b_e}':a='255*clip({alpha_expr},0,1)',"
        f"scale={canvas.width}:{canvas.height}:flags=neighbor[{ov_label}]"
    )


def _blur_overlay_chain(
    parts: list[str],
    in_tag: str,
    out_tag: str,
    sl: _Slice,
    idx: int,
    canvas: Canvas,
) -> None:
    bt = TABLE["transition"]["blur_through"]
    sigma = _fmt(float(bt["blur_max_sigma"]))
    dur_s = _slice_pad_dur(sl.f0, sl.f1)
    env_terms: list[str] = []
    for tr in sl.blur_trs:
        g0, g1 = _frame_gate(tr.j - tr.h, tr.j + tr.h)
        env_terms.append(f"if(gte(T,{_fmt(g0)})*lt(T,{_fmt(g1)}),{_blur_envelope_raw(tr, 'T')},0)")
    p_expr = _fold_max(env_terms)

    parts.append(f"[{in_tag}]split=2[fxbb{idx}][fxbs{idx}]")
    parts.append(f"[fxbs{idx}]gblur=sigma={sigma}:steps={BLUR_GBLUR_STEPS},format=yuva420p[fxbg{idx}]")
    parts.append(
        f"color=c=0x000000:s=2x2:r={FPS}:d={dur_s},format=gray,"
        f"settb=1/{FPS},setpts=N+{sl.f0},"
        f"geq=lum='255*clip({p_expr},0,1)',"
        f"scale={canvas.width}:{canvas.height}:flags=neighbor[fxbm{idx}]"
    )
    parts.append(f"[fxbg{idx}][fxbm{idx}]alphamerge=shortest=1[fxba{idx}]")
    parts.append(f"[fxbb{idx}][fxba{idx}]overlay=0:0:shortest=1[{out_tag}]")


def _apply_glitch_shifts(glitch_trs: tuple[JoinTransition, ...], canvas: Canvas) -> str:
    raw_shift = float(TABLE["transition"]["glitch"]["shift_px"])
    base_shift = max(GLITCH_MIN_SHIFT_PX, round(raw_shift * canvas.width / GLITCH_BASE_WIDTH_PX))
    filters: list[str] = []
    for tr in glitch_trs:
        for lo_f, hi_f, sign, mult in GLITCH_PULSES:
            shift = max(GLITCH_MIN_SHIFT_PX, round(base_shift * mult))
            t_lo = _fmt(tr.j + lo_f * tr.h)
            t_hi = _fmt(tr.j + hi_f * tr.h)
            filters.append(
                f"rgbashift=rh={sign * shift}:bh={-sign * shift}:edge=smear:enable='between(t,{t_lo},{t_hi})'"
            )
    filters.append("format=yuv420p")
    return ",".join(filters)


def _apply_slice_effects(
    parts: list[str],
    in_tag: str,
    out_tag: str,
    sl: _Slice,
    idx: int,
    fx: "VideoFx",
    canvas: Canvas,
    *,
    prefix_filter: str = "",
) -> None:
    cur = in_tag
    chain_prefix = f"{prefix_filter}," if prefix_filter else ""
    has_post = bool(sl.blur_trs or sl.glitch_trs or sl.color_trs)

    if sl.zoom:
        t_lo = sl.f0 / FPS
        t_hi = (sl.f1 / FPS) if sl.f1 is not None else float("inf")
        sub_eff = tuple(
            e
            for e in fx.effects
            if e.get("type", "zoom") == "zoom" and float(e["end"]) > t_lo - SLICE_FRAME_EPS_S and float(e["start"]) < t_hi + SLICE_FRAME_EPS_S
        )
        sub_zt = tuple(
            tr
            for tr in fx.transitions
            if tr.type in SCALE_TR_TYPES and tr.j + tr.h > t_lo - SLICE_FRAME_EPS_S and tr.j - tr.h < t_hi + SLICE_FRAME_EPS_S
        )
        exprs = _zoom_exprs_subset(sub_eff, sub_zt, canvas, time_var="t")
        if exprs is None:
            raise ValueError("Ekspresi zoom tidak ditemukan untuk irisan aktif.")
        s_e, x_e, y_e = exprs
        w, h = canvas.width, canvas.height
        z_out = f"fxz{idx}" if has_post else out_tag
        parts.append(
            f"[{cur}]{chain_prefix}"
            f"scale=w='round({w}*({s_e})/2)*2':h='round({h}*({s_e})/2)*2':eval=frame:flags=bilinear,"
            f"crop={w}:{h}:x='clip(round(({x_e})*(iw/{w})),0,iw-{w})':"
            f"y='clip(round(({y_e})*(ih/{h})),0,ih-{h})':exact=1,setsar=1[{z_out}]"
        )
        cur = z_out
        chain_prefix = ""

    if chain_prefix:
        if has_post:
            b_tag = f"fxb{idx}"
            parts.append(f"[{cur}]{prefix_filter}[{b_tag}]")
            cur = b_tag
        else:
            parts.append(f"[{cur}]{prefix_filter}[{out_tag}]")
            return

    if sl.blur_trs:
        bl_out = f"fxbl{idx}" if (sl.glitch_trs or sl.color_trs) else out_tag
        _blur_overlay_chain(parts, cur, bl_out, sl, idx, canvas)
        cur = bl_out

    if sl.glitch_trs:
        gl_out = f"fxgl{idx}" if sl.color_trs else out_tag
        parts.append(f"[{cur}]{_apply_glitch_shifts(sl.glitch_trs, canvas)}[{gl_out}]")
        cur = gl_out

    if sl.color_trs:
        ov_tag = f"fxov{idx}"
        parts.append(_color_overlay_chain(ov_tag, sl.f0, sl.f1, sl.color_trs, canvas))
        parts.append(f"[{cur}][{ov_tag}]overlay=0:0:shortest=1[{out_tag}]")


def video_fx_filters(
    in_label: str,
    out_label: str,
    fx: "VideoFx",
    *,
    win: tuple[float, float] | None = None,
    total_frames: int | None = None,
    canvas: Canvas = DEFAULT_CANVAS,
) -> list[str]:
    """Build ffmpeg filtergraph steps applying ``fx`` after ``concat`` while skipping untouched spans."""
    if win is not None:
        n_base = int(math.floor(win[0] * FPS + SLICE_FRAME_EPS_S))
        n_end: int | None = max(n_base + 1, frame_index(win[1]))
    else:
        n_base = 0
        n_end = total_frames

    slices = _build_slices(fx, n_base, n_end)
    active_any = any(sl.zoom or sl.color_trs or sl.blur_trs or sl.glitch_trs for sl in slices)
    if not active_any:
        return [f"[{in_label}]settb=1/{FPS},setpts=N+{n_base}[{out_label}]"]

    parts: list[str] = []
    if len(slices) == 1:
        sl = slices[0]
        parts.append(f"[{in_label}]settb=1/{FPS},setpts=N+{n_base}[fxg]")
        _apply_slice_effects(parts, "fxg", out_label, sl, 0, fx, canvas)
        return parts

    parts.append(f"[{in_label}]settb=1/{FPS},setpts=N+{n_base}[fxg]")
    sp_labels = "".join(f"[fxsp{i}]" for i in range(len(slices)))
    parts.append(f"[fxg]split={len(slices)}{sp_labels}")

    sl_labels: list[str] = []
    for i, sl in enumerate(slices):
        lf0 = sl.f0 - n_base
        lf1 = (sl.f1 - n_base) if sl.f1 is not None else None
        trim_f = f"trim=start_frame={lf0}:end_frame={lf1}" if lf1 is not None else f"trim=start_frame={lf0}"
        sl_tag = f"fxsl{i}"
        _apply_slice_effects(parts, f"fxsp{i}", sl_tag, sl, i, fx, canvas, prefix_filter=trim_f)
        sl_labels.append(f"[{sl_tag}]")

    parts.append(
        f"{''.join(sl_labels)}concat=n={len(slices)}:v=1:a=0,settb=1/{FPS},setpts=N+{n_base}[{out_label}]"
    )
    return parts
