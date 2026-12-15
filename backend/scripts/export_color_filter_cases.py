"""Export shared YUV/RGB color filter test cases to ``shared/color_filter_cases.json``.

Run from ``backend/``: ``uv run python scripts/export_color_filter_cases.py``.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import REPO_DIR  # noqa: E402
from app.domain.color_filter import (  # noqa: E402
    FILTER_KEYS,
    K_BRIGHTNESS,
    K_CONTRAST,
    K_TEMPERATURE,
    NEUTRAL,
    PRESETS,
    apply_yuv,
    apply_yuv_raw,
)

# BT.709 coefficients
_KR = 0.2126
_KG = 0.7152
_KB = 0.0722
_U_TO_B = 2.0 * (1.0 - _KB)
_V_TO_R = 2.0 * (1.0 - _KR)
_U_TO_G = -2.0 * _KB * (1.0 - _KB) / _KG
_V_TO_G = -2.0 * _KR * (1.0 - _KR) / _KG

TEST_PIXELS: tuple[tuple[str, tuple[int, int, int]], ...] = (
    ("black", (16, 128, 128)),
    ("white", (235, 128, 128)),
    ("midgray", (126, 128, 128)),
    ("red", (81, 90, 240)),
    ("green", (145, 54, 34)),
    ("blue", (41, 240, 110)),
    ("warm_tone", (180, 100, 150)),
)


def _yuv_norm_to_rgb255(yn: float, un: float, vn: float) -> tuple[list[int], bool]:
    r_f = (yn + _V_TO_R * vn) * 255.0
    g_f = (yn + _U_TO_G * un + _V_TO_G * vn) * 255.0
    b_f = (yn + _U_TO_B * un) * 255.0
    clipped = any(ch < -0.5 or ch > 255.5 for ch in (r_f, g_f, b_f))
    rgb = [max(0, min(255, round(ch))) for ch in (r_f, g_f, b_f)]
    return rgb, clipped


def _yuv_to_rgb255(y: int, u: int, v: int) -> tuple[list[int], bool]:
    return _yuv_norm_to_rgb255((y - 16.0) / 219.0, (u - 128.0) / 224.0, (v - 128.0) / 224.0)


def _apply_yuv_norm(y: int, u: int, v: int, values: dict[str, int]) -> tuple[float, float, float]:
    yn = (y - 16.0) / 219.0
    un = (u - 128.0) / 224.0
    vn = (v - 128.0) / 224.0
    b = values["brightness"] / 100.0
    c = values["contrast"] / 100.0
    s = values["saturation"] / 100.0
    t = values["temperature"] / 100.0
    return (
        (yn - 0.5) * (1.0 + K_CONTRAST * c) + 0.5 + K_BRIGHTNESS * b,
        un * (1.0 + s) - K_TEMPERATURE * t,
        vn * (1.0 + s) + K_TEMPERATURE * t,
    )


def _settings() -> list[tuple[str, dict[str, int]]]:
    out: list[tuple[str, dict[str, int]]] = [("neutral", dict(NEUTRAL))]
    for key in FILTER_KEYS:
        for val in (-100, -50, 50, 100):
            out.append((f"{key}_{val}", {**NEUTRAL, key: val}))
    for preset in PRESETS:
        out.append((f"preset_{preset.id}", dict(preset.values)))
    return out


def main() -> None:
    cases: list[dict] = []
    for px_name, (y, u, v) in TEST_PIXELS:
        rgb_in, in_clipped = _yuv_to_rgb255(y, u, v)
        for set_name, values in _settings():
            yr, ur, vr = apply_yuv_raw(y, u, v, values)
            y_out, u_out, v_out = apply_yuv(y, u, v, values)
            yuv_clipped = (yr, ur, vr) != (y_out, u_out, v_out)
            yn_out, un_out, vn_out = _apply_yuv_norm(y, u, v, values)
            rgb_out, out_clipped = _yuv_norm_to_rgb255(yn_out, un_out, vn_out)
            cases.append({
                "name": f"{px_name}__{set_name}",
                "yuv_in": [y, u, v],
                "values": values,
                "yuv_out": [y_out, u_out, v_out],
                "rgb_in": rgb_in,
                "rgb_out": rgb_out,
                "clipped": in_clipped or yuv_clipped or out_clipped,
            })

    out_path = REPO_DIR / "shared" / "color_filter_cases.json"
    text = json.dumps({"cases": cases}, indent=2, ensure_ascii=False) + "\n"
    tmp = out_path.with_suffix(out_path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    tmp.replace(out_path)
    print(f"wrote {len(cases)} cases to {out_path}")


if __name__ == "__main__":
    main()
