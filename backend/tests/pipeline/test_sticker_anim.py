import ast
import math
import operator
import pytest

from app.domain.clip_doc import NEW_IN_TYPES
from app.domain.text_animation import OUT_TYPES, duration, fit_in_out, state_at
from app.pipeline.render_v2 import PngOverlay
from app.pipeline.sticker_anim import (
    bounded_image_loop_filters,
    sticker_filter_chain,
    sticker_opacity_enable,
    sticker_prop_expr,
)


_FUNCS = {
    "clip": lambda x, lo, hi: max(lo, min(hi, x)),
    "lt": lambda a, b: 1.0 if a < b else 0.0,
    "lte": lambda a, b: 1.0 if a <= b else 0.0,
    "gt": lambda a, b: 1.0 if a > b else 0.0,
    "gte": lambda a, b: 1.0 if a >= b else 0.0,
    "between": lambda x, a, b: 1.0 if a <= x <= b else 0.0,
    "pow": lambda a, b: a**b,
    "round": lambda a: float(round(a)),
    "max": lambda *xs: max(xs),
    "min": lambda *xs: min(xs),
}
_BINOPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}
_UNOPS = {ast.UAdd: operator.pos, ast.USub: operator.neg}


def _eval_ffexpr(expr: str, env: dict[str, float]) -> float:
    # Translate ffmpeg if(cond, a, b) recursively after parsing a tiny function AST.
    # Preprocess `if(` into `_ff_if(` since `if` is a Python keyword.
    node = ast.parse(expr.replace("if(", "_ff_if("), mode="eval").body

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
            return float(_FUNCS[fn](*[ev(a) for a in n.args]))
        raise AssertionError(f"Unsupported AST node: {ast.dump(n)}")

    return ev(node)


def _expected_prop(prop: str, t: float, start: float, end: float, in_type: str, out_type: str) -> float:
    defaults = {"scale": 1.0, "dx": 0.0, "dy": 0.0, "opacity": 1.0}
    shown = max(0.0, end - start)
    d_in, d_out = fit_in_out(shown, in_type, out_type)
    t_in_end = start + d_in
    t_out_start = end - d_out
    if d_in > 1e-4 and t < t_in_end:
        base_in = duration("in", in_type)
        st = state_at("in", in_type, (t - start) * (base_in / d_in))
        return float(getattr(st, prop))
    if d_out > 1e-4 and t >= t_out_start:
        base_out = duration("out", out_type)
        st = state_at("out", out_type, (t - t_out_start) * (base_out / d_out))
        return float(getattr(st, prop))
    return defaults[prop]


@pytest.mark.parametrize("in_type", NEW_IN_TYPES)
@pytest.mark.parametrize("out_type", OUT_TYPES)
def test_sticker_exprs_match_state_at_for_all_pairs(in_type: str, out_type: str):
    start, end = 2.4, 5.8
    samples = [
        start,
        start + 0.03,
        start + 0.08,
        start + 0.14,
        start + 0.21,
        4.0,
        end - 0.21,
        end - 0.11,
        end - 0.03,
        end,
    ]
    for prop, tvar in (("scale", "t"), ("dx", "t"), ("dy", "t"), ("opacity", "T")):
        expr = sticker_prop_expr(prop, start, end, in_type, out_type, time_var=tvar)
        for t in samples:
            expected = _expected_prop(prop, t, start, end, in_type, out_type)
            if expr is None:
                assert expected == pytest.approx({"scale": 1.0, "dx": 0.0, "dy": 0.0, "opacity": 1.0}[prop])
            else:
                got = _eval_ffexpr(expr, {tvar: t})
                assert got == pytest.approx(expected, abs=1e-4), f"{in_type}/{out_type} {prop} at t={t}"


def test_short_duration_squeezes_in_and_out_to_match_fit_in_out():
    start, end = 1.0, 1.24  # 0.24s shorter than fade in (0.25) + fade out (0.25)
    expr = sticker_prop_expr("opacity", start, end, "fade", "fade", time_var="T")
    assert expr is not None
    for i in range(11):
        t = start + (end - start) * (i / 10.0)
        got = _eval_ffexpr(expr, {"T": t})
        exp = _expected_prop("opacity", t, start, end, "fade", "fade")
        assert got == pytest.approx(exp, abs=1e-4)


def test_bounded_image_loop_filters_has_settb_before_setpts():
    chain = bounded_image_loop_filters(1.0, 2.5, fps=30)
    assert "settb=1/30" in chain
    assert chain.index("settb=1/30") < chain.index("setpts=N/30/TB")


def test_sticker_filter_chain_decode_once_loop_trim_and_negative_rot():
    ov = PngOverlay(
        path="x.png",  # type: ignore[arg-type]
        x=0.5,
        y=0.4,
        size=200,
        height=150,
        start=4.0,
        end=8.0,
        rotation=30.0,
        opacity=0.7,
        in_type="pop",
        out_type="fade",
        legacy=False,
    )
    parts, out_v, x_expr, y_expr = sticker_filter_chain(3, 0, ov, eff_start=4.0, eff_dur=4.05)
    chain = parts[0]
    rad_neg = f"{math.radians(-30.0):.6f}".rstrip("0").rstrip(".")
    expected_prefix = (
        f"[3:v]scale=200:150,format=rgba,colorchannelmixer=aa=0.7,"
        f"rotate={rad_neg}:c=none:ow='rotw({rad_neg})':oh='roth({rad_neg})',"
        f"settb=1/30,loop=loop=-1:size=1,setpts=N/30/TB,trim=duration=4.05,setpts=PTS+4/TB"
    )
    assert chain.startswith(expected_prefix), chain
    assert "geq=" in chain
    assert chain.index("loop=loop=-1:size=1") < chain.index("geq=")
    en = sticker_opacity_enable(4.0, 8.0, "pop", "fade")
    assert en is not None
    assert f"enable='{en}'" in chain
    assert ":eval=frame" in chain
    assert chain.index("setpts=PTS+4/TB") < chain.index(":eval=frame")
    assert out_v == "ov0"
    assert x_expr == "540-w/2"
    assert y_expr == "768-h/2"
