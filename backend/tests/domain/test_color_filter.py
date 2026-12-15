"""Tests for shared color filter table, YUV math, and lutyuv expressions (V15b)."""
import ast
import json
import math
import operator
import re

import pytest

from app.core.config import REPO_DIR
from app.domain.color_filter import (
    FILTER_KEYS,
    NEUTRAL,
    PRESETS,
    apply_yuv,
    is_neutral,
    lutyuv_filter,
    resolve_filter,
)

TABLE_DATA = json.loads((REPO_DIR / "shared" / "color_filters.json").read_text(encoding="utf-8"))
CASES_PATH = REPO_DIR / "shared" / "color_filter_cases.json"
CASES_DATA = (
    json.loads(CASES_PATH.read_text(encoding="utf-8"))
    if CASES_PATH.is_file()
    else {"cases": [{"name": "missing_fixture"}]}
)


def _eval_lutyuv_expr(expr: str, val: int) -> int:
    """Safe small evaluator for lutyuv channel expressions (val, clip, round, +-*/)."""
    env_funcs = {
        "clip": lambda x, lo, hi: max(lo, min(hi, x)),
        "round": lambda x: math.floor(x + 0.5) if x >= 0 else -math.floor(-x + 0.5),
    }
    ops = {
        ast.Add: operator.add,
        ast.Sub: operator.sub,
        ast.Mult: operator.mul,
        ast.Div: operator.truediv,
        ast.USub: operator.neg,
        ast.UAdd: operator.pos,
    }

    def _ev(node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return _ev(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return float(node.value)
        if isinstance(node, ast.Name) and node.id == "val":
            return float(val)
        if isinstance(node, ast.BinOp) and type(node.op) in ops:
            return ops[type(node.op)](_ev(node.left), _ev(node.right))
        if isinstance(node, ast.UnaryOp) and type(node.op) in ops:
            return ops[type(node.op)](_ev(node.operand))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in env_funcs:
            args = [_ev(a) for a in node.args]
            return float(env_funcs[node.func.id](*args))
        raise AssertionError(f"Unsupported AST in lutyuv expr: {ast.dump(node)}")

    tree = ast.parse(expr, mode="eval")
    return int(_ev(tree))


def _parse_lutyuv_channels(chain: str) -> dict[str, str]:
    match = re.fullmatch(r"lutyuv=y='([^']+)':u='([^']+)':v='([^']+)'", chain)
    assert match is not None, f"Unexpected lutyuv format: {chain}"
    return {"y": match.group(1), "u": match.group(2), "v": match.group(3)}


def test_neutral_identity():
    assert is_neutral(NEUTRAL)
    assert is_neutral(None)
    for y in (16, 81, 126, 180, 235):
        for u in (16, 90, 128, 240):
            assert apply_yuv(y, u, u, NEUTRAL) == (y, u, u)


def test_saturation_minus_100_is_gray():
    vals = {**NEUTRAL, "saturation": -100}
    for y, u, v in ((81, 90, 240), (145, 54, 34), (41, 240, 110), (180, 100, 150)):
        _, out_u, out_v = apply_yuv(y, u, v, vals)
        assert out_u == 128
        assert out_v == 128


def test_brightness_plus_100_offset():
    vals = {**NEUTRAL, "brightness": 100}
    y_out, u_out, v_out = apply_yuv(126, 128, 128, vals)
    assert y_out == 126 + round(0.15 * 219)
    assert y_out == 159
    assert (u_out, v_out) == (128, 128)


@pytest.mark.parametrize("case", CASES_DATA["cases"], ids=lambda c: c["name"])
def test_cases_match_fixture(case):
    assert CASES_PATH.is_file(), "shared/color_filter_cases.json belum dibuat"
    y_in, u_in, v_in = case["yuv_in"]
    y_out, u_out, v_out = apply_yuv(y_in, u_in, v_in, case["values"])
    assert [y_out, u_out, v_out] == case["yuv_out"]


def test_lutyuv_matches_apply_yuv():
    samples = [p.values for p in PRESETS] + [
        {"brightness": -100, "contrast": 50, "saturation": 100, "temperature": -100},
        {"brightness": 50, "contrast": -50, "saturation": -50, "temperature": 50},
    ]
    for values in samples:
        exprs = _parse_lutyuv_channels(lutyuv_filter(values))
        for ch_val in range(256):
            ey = _eval_lutyuv_expr(exprs["y"], ch_val)
            eu = _eval_lutyuv_expr(exprs["u"], ch_val)
            ev = _eval_lutyuv_expr(exprs["v"], ch_val)
            ay, _, _ = apply_yuv(ch_val, 128, 128, values)
            _, au, _ = apply_yuv(126, ch_val, 128, values)
            _, _, av = apply_yuv(126, 128, ch_val, values)
            assert ey == ay, f"Y mismatch for val={ch_val}, values={values}"
            assert eu == au, f"U mismatch for val={ch_val}, values={values}"
            assert ev == av, f"V mismatch for val={ch_val}, values={values}"


def test_resolve_filter_rules():
    warm = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    custom = {"mode": "custom", "brightness": 0, "contrast": 15, "saturation": -100, "temperature": 0}
    custom_zero = {"mode": "custom", "brightness": 0, "contrast": 0, "saturation": 0, "temperature": 0}

    assert resolve_filter(None, warm) == warm
    assert resolve_filter(None, NEUTRAL) is None
    assert resolve_filter({"mode": "none"}, warm) is None
    assert resolve_filter(custom, warm) == {
        "brightness": 0,
        "contrast": 15,
        "saturation": -100,
        "temperature": 0,
    }
    assert resolve_filter(custom_zero, warm) is None


def test_presets_match_shared_table():
    assert FILTER_KEYS == ("brightness", "contrast", "saturation", "temperature")
    assert len(PRESETS) == len(TABLE_DATA["presets"]) == 9
    for preset, raw in zip(PRESETS, TABLE_DATA["presets"]):
        assert preset.id == raw["id"]
        assert preset.label == raw["label"]
        assert preset.values == raw["values"]
