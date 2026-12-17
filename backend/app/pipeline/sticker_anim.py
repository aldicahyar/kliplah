"""FFmpeg filter expression builders for V15c animated PNG stickers."""

import math
from typing import TYPE_CHECKING

from app.domain.text_animation import _TABLE, fit_in_out
from app.pipeline.render import OUT_H, OUT_W

if TYPE_CHECKING:
    from app.pipeline.render_v2 import PngOverlay

_PROP_DEFAULTS: dict[str, str] = {
    "scale": "1",
    "dx": "0",
    "dy": "0",
    "opacity": "1",
}


def fmt_ff_num(v: float) -> str:
    s = f"{v:.6f}".rstrip("0").rstrip(".")
    if s in ("", "-0"):
        return "0"
    return s


def ease_ff_expr(easing: str, u_expr: str) -> str:
    """Build an FFmpeg clamped easing expression using the shared curve definitions."""
    s_expr = f"clip({u_expr},0,1)"
    if easing == "linear":
        return s_expr
    if easing == "easeOutCubic":
        return f"(1-pow(1-{s_expr},3))"
    if easing == "easeInCubic":
        return f"pow({s_expr},3)"
    if easing == "easeInOutSine":
        return f"(0.5-cos(PI*{s_expr})/2)"
    if easing == "bounce":
        return f"(1-pow(1-{s_expr},2))"
    raise ValueError(f"Kurva easing '{easing}' tidak dikenal.")


def _phase_expr(kind: str, anim_type: str, prop: str, u_expr: str) -> str | None:
    if anim_type == "none":
        return None
    spec = _TABLE[kind][anim_type]
    kfs = spec.get("keyframes") or []
    pts = [(float(kf["at"]), float(kf[prop])) for kf in kfs if prop in kf]
    if not pts:
        return None
    if len(pts) == 1:
        return fmt_ff_num(pts[0][1])

    easing = spec["easing"]
    expr = fmt_ff_num(pts[-1][1])
    for (a0, v0), (a1, v1) in reversed(list(zip(pts, pts[1:]))):
        span = a1 - a0
        if span <= 1e-6:
            seg_val = fmt_ff_num(v1)
        else:
            raw_u = (
                u_expr
                if a0 == 0.0 and a1 == 1.0
                else (
                    f"({u_expr}/{fmt_ff_num(a1)})"
                    if a0 == 0.0
                    else f"(({u_expr}-{fmt_ff_num(a0)})/{fmt_ff_num(span)})"
                )
            )
            e = ease_ff_expr(easing, raw_u)
            delta = v1 - v0
            seg_val = fmt_ff_num(v0) if abs(delta) <= 1e-9 else f"({fmt_ff_num(v0)}+{fmt_ff_num(delta)}*{e})"
        expr = f"if(lt({u_expr},{fmt_ff_num(a1)}),{seg_val},{expr})"

    if pts[0][0] > 0.0:
        expr = f"if(lte({u_expr},{fmt_ff_num(pts[0][0])}),{fmt_ff_num(pts[0][1])},{expr})"
    return expr


def sticker_prop_expr(
    prop: str,
    start: float,
    end: float,
    in_type: str,
    out_type: str,
    time_var: str = "t",
) -> str | None:
    """Build an FFmpeg arithmetic expression matching ``state_at`` for ``prop`` over ``[start, end]``."""
    shown = max(0.0, end - start)
    if shown <= 1e-4 or (in_type == "none" and out_type == "none"):
        return None
    d_in, d_out = fit_in_out(shown, in_type, out_type)
    t_in_end = start + d_in
    t_out_start = end - d_out
    default = _PROP_DEFAULTS[prop]

    in_part = (
        _phase_expr("in", in_type, prop, f"clip(({time_var}-{fmt_ff_num(start)})/{fmt_ff_num(d_in)},0,1)")
        if d_in > 1e-4
        else None
    )
    out_part = (
        _phase_expr("out", out_type, prop, f"clip(({time_var}-{fmt_ff_num(t_out_start)})/{fmt_ff_num(d_out)},0,1)")
        if d_out > 1e-4
        else None
    )
    if in_part is None and out_part is None:
        return None

    tail = f"if(gte({time_var},{fmt_ff_num(t_out_start)}),{out_part},{default})" if out_part is not None else default
    if in_part is not None:
        return f"if(lt({time_var},{fmt_ff_num(t_in_end)}),{in_part},{tail})"
    return tail


def sticker_opacity_enable(start: float, end: float, in_type: str, out_type: str) -> str | None:
    """Return FFmpeg ``enable`` expression covering only animated opacity spans (empty plateau bypassed)."""
    shown = max(0.0, end - start)
    if shown <= 1e-4 or (in_type == "none" and out_type == "none"):
        return None
    d_in, d_out = fit_in_out(shown, in_type, out_type)
    spans: list[str] = []
    if d_in > 1e-4 and _phase_expr("in", in_type, "opacity", "u") is not None:
        spans.append(f"between(t,{fmt_ff_num(start)},{fmt_ff_num(start + d_in)})")
    if d_out > 1e-4 and _phase_expr("out", out_type, "opacity", "u") is not None:
        spans.append(f"between(t,{fmt_ff_num(end - d_out)},{fmt_ff_num(end)})")
    return "+".join(spans) if spans else None


def bounded_image_loop_filters(
    eff_start: float,
    eff_dur: float,
    *,
    fps: int = 30,
    frame_offset: int | None = None,
    grid_origin: float = 0.0,
    grid_ticks: int | None = None,
) -> str:
    """Loop one pre-processed RGBA frame into bounded fps timestamps aligned to the video frame grid."""
    parts = [f"settb=1/{fps},loop=loop=-1:size=1,setpts=N,trim=duration={fmt_ff_num(eff_dur)}"]
    if grid_ticks is not None:
        total_ticks = (frame_offset or 0) + grid_ticks
        if total_ticks > 0:
            parts.append(f"setpts=PTS+{total_ticks}")
    else:
        shift_terms: list[str] = []
        if frame_offset is not None:
            if frame_offset > 0:
                shift_terms.append(str(frame_offset))
            if grid_origin != 0.0:
                shift_terms.append(f"{fmt_ff_num(grid_origin)}/TB")
        elif eff_start != 0.0:
            shift_terms.append(f"{fmt_ff_num(eff_start)}/TB")
        if shift_terms:
            parts.append("setpts=PTS+" + "+".join(shift_terms))
    return ",".join(parts)


def sticker_filter_chain(
    in_idx: int,
    ov_i: int,
    ov: "PngOverlay",
    *,
    eff_start: float | None = None,
    eff_dur: float | None = None,
    fps: int = 30,
    frame_offset: int | None = None,
    grid_origin: float = 0.0,
    grid_ticks: int | None = None,
) -> tuple[list[str], str, str, str]:
    """Build filter chain and overlay ``(x_expr, y_expr)`` for one non-legacy V15c sticker."""
    w = ov.size
    h = ov.height if ov.height is not None else ov.size
    chain = f"[{in_idx}:v]scale={w}:{h},format=rgba"

    if ov.opacity < 1.0:
        chain += f",colorchannelmixer=aa={fmt_ff_num(ov.opacity)}"

    if ov.rotation != 0.0:
        # Positive editor rotation is CCW (matching ASS \frz); FFmpeg rotate is CW so negate radians.
        rad = fmt_ff_num(math.radians(-ov.rotation))
        chain += f",rotate={rad}:c=none:ow='rotw({rad})':oh='roth({rad})'"

    start_s = ov.start if eff_start is None else eff_start
    dur_s = max(0.04, round(ov.end - ov.start + 0.05, 4)) if eff_dur is None else eff_dur
    chain += (
        f",{bounded_image_loop_filters(start_s, dur_s, fps=fps, frame_offset=frame_offset, grid_origin=grid_origin, grid_ticks=grid_ticks)}"
    )

    op_expr = sticker_prop_expr("opacity", ov.start, ov.end, ov.in_type, ov.out_type, time_var="T")
    op_enable = sticker_opacity_enable(ov.start, ov.end, ov.in_type, ov.out_type)
    if op_expr is not None and op_enable is not None:
        chain += f",geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*({op_expr})':enable='{op_enable}'"

    scale_expr = sticker_prop_expr("scale", ov.start, ov.end, ov.in_type, ov.out_type, time_var="t")
    if scale_expr is not None:
        chain += f",scale=w='max(2,round(iw*({scale_expr})))':h='max(2,round(ih*({scale_expr})))':eval=frame"

    out_label = f"ov{ov_i}"
    cx, cy = round(ov.x * OUT_W), round(ov.y * OUT_H)
    dx_expr = sticker_prop_expr("dx", ov.start, ov.end, ov.in_type, ov.out_type, time_var="t")
    dy_expr = sticker_prop_expr("dy", ov.start, ov.end, ov.in_type, ov.out_type, time_var="t")
    x_expr = f"{cx}-w/2+({dx_expr})" if dx_expr is not None else f"{cx}-w/2"
    y_expr = f"{cy}-h/2+({dy_expr})" if dy_expr is not None else f"{cy}-h/2"
    return [f"{chain}[{out_label}]"], out_label, x_expr, y_expr
