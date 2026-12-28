"""FFmpeg filtergraph builders for V15d zoom blocks and transitions."""
from __future__ import annotations

import ast
import math
import operator
from dataclasses import dataclass
from typing import TYPE_CHECKING

from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.video_effects import (
    FPS,
    PAN_CURVE,
    TABLE,
    JoinTransition,
    frame_index,
    has_zoom_pan,
)
from app.pipeline.sticker_anim import ease_ff_expr as _ease_expr
from app.pipeline.sticker_anim import fmt_ff_num as _fmt

if TYPE_CHECKING:
    from app.pipeline.render_v2 import VideoFx

SLICE_FRAME_EPS_S = 1e-6
COLOR_SLICE_TAIL_PAD_S = 0.1
UNBOUNDED_COLOR_DUR_S = 60

_EVAL_FUNCS = {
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
    for tr in reversed(zts):
        g0, g1 = _bounds(tr.j - tr.h, tr.j + tr.h)
        zt_expr = f"if(gte({time_var},{_fmt(g0)})*lt({time_var},{_fmt(g1)}),{_zt_scale_expr(tr, time_var)},{zt_expr})"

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
    zts = tuple(tr for tr in fx.transitions if tr.type == "zoom_through")
    return _zoom_exprs_subset(fx.effects, zts, canvas, time_var="t", use_frame_gate=False)


@dataclass(frozen=True)
class _Slice:
    f0: int
    f1: int | None
    zoom: bool
    color_trs: tuple[JoinTransition, ...]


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
        spans.append((tr.j - tr.h, tr.j + tr.h, "zoom" if tr.type == "zoom_through" else "color", tr))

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
        ):
            merged[-1] = _Slice(f0=merged[-1].f0, f1=sl.f1, zoom=sl.zoom, color_trs=sl.color_trs)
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
        raw_slices.append(_Slice(f0=a, f1=b, zoom=has_zoom, color_trs=c_trs))

    if n_end is None:
        raw_slices.append(_Slice(f0=sorted_pts[-1], f1=None, zoom=False, color_trs=()))
    return _merge_adjacent_slices(raw_slices)


def _color_overlay_chain(
    ov_label: str,
    f0: int,
    f1: int | None,
    color_trs: tuple[JoinTransition, ...],
    canvas: Canvas,
) -> str:
    colors = TABLE["transition"]["colors"]
    dur_s = _fmt(((f1 - f0) / FPS) + COLOR_SLICE_TAIL_PAD_S) if f1 is not None else str(UNBOUNDED_COLOR_DUR_S)

    alpha_terms: list[str] = []
    white_conds: list[str] = []
    has_black = False
    has_white = False
    for tr in color_trs:
        c_hex = colors[tr.type]
        if c_hex == "#FFFFFF":
            has_white = True
        else:
            has_black = True
        lo = _fmt(tr.j - tr.h)
        mid = _fmt(tr.j)
        h_s = _fmt(tr.h)
        g0, g1 = _frame_gate(tr.j - tr.h, tr.j + tr.h)
        g0_s, g1_s = _fmt(g0), _fmt(g1)
        up = f"clip((T-{lo})/{h_s},0,1)"
        down = f"clip(1-(T-{mid})/{h_s},0,1)"
        term = f"if(gte(T,{g0_s})*lt(T,{g1_s}),if(lt(T,{mid}),{up},{down}),0)"
        alpha_terms.append(term)
        if c_hex == "#FFFFFF":
            white_conds.append(f"gte(T,{g0_s})*lt(T,{g1_s})")

    alpha_expr = "+".join(alpha_terms) if len(alpha_terms) > 1 else alpha_terms[0]
    if has_white and not has_black:
        base_hex = "0xFFFFFF"
        r_e = g_e = b_e = "255"
    elif has_black and not has_white:
        base_hex = "0x000000"
        r_e = g_e = b_e = "0"
    else:
        base_hex = "0x000000"
        w_cond = "+".join(white_conds)
        r_e = g_e = b_e = f"255*gt({w_cond},0)"

    return (
        f"color=c={base_hex}:s=2x2:r={FPS}:d={dur_s},format=rgba,"
        f"settb=1/{FPS},setpts=N+{f0},"
        f"geq=r='{r_e}':g='{g_e}':b='{b_e}':a='255*clip({alpha_expr},0,1)',"
        f"scale={canvas.width}:{canvas.height}:flags=neighbor[{ov_label}]"
    )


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
            if tr.type == "zoom_through" and tr.j + tr.h > t_lo - SLICE_FRAME_EPS_S and tr.j - tr.h < t_hi + SLICE_FRAME_EPS_S
        )
        exprs = _zoom_exprs_subset(sub_eff, sub_zt, canvas, time_var="t")
        if exprs is None:
            raise ValueError("Ekspresi zoom tidak ditemukan untuk irisan aktif.")
        s_e, x_e, y_e = exprs
        w, h = canvas.width, canvas.height
        z_out = out_tag if not sl.color_trs else f"fxz{idx}"
        parts.append(
            f"[{cur}]{chain_prefix}"
            f"scale=w='round({w}*({s_e})/2)*2':h='round({h}*({s_e})/2)*2':eval=frame:flags=bilinear,"
            f"crop={w}:{h}:x='clip(round(({x_e})*(iw/{w})),0,iw-{w})':"
            f"y='clip(round(({y_e})*(ih/{h})),0,ih-{h})':exact=1,setsar=1[{z_out}]"
        )
        cur = z_out
        chain_prefix = ""

    if sl.color_trs:
        if chain_prefix:
            b_tag = f"fxb{idx}"
            parts.append(f"[{cur}]{prefix_filter}[{b_tag}]")
            cur = b_tag
        ov_tag = f"fxov{idx}"
        parts.append(_color_overlay_chain(ov_tag, sl.f0, sl.f1, sl.color_trs, canvas))
        parts.append(f"[{cur}][{ov_tag}]overlay=0:0:shortest=1[{out_tag}]")
    elif chain_prefix:
        parts.append(f"[{cur}]{prefix_filter}[{out_tag}]")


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
    active_any = any(sl.zoom or sl.color_trs for sl in slices)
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
