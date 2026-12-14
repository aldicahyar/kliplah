"""Pure ffmpeg filtergraph geometry builders for all seven v2 clip layouts."""
import math
import re
from dataclasses import dataclass, field

from app.core.errors import AppError
from app.domain.layouts import FACECAM_LAYOUTS, validate_layout_params
from app.pipeline.reframe import crop_x_px

OUT_W, OUT_H = 1080, 1920
PREVIEW_BLUR_W, PREVIEW_BLUR_H = 270, 480
_HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


@dataclass(frozen=True)
class SegmentGeometry:
    """Resolved geometry inputs for rendering one layout segment."""

    layout: str
    params: dict
    src_w: int
    src_h: int
    facecam_box: dict | None = None
    background: dict = field(default_factory=lambda: {"type": "blur", "color": "#000000"})


def _even(value: float) -> int:
    return max(2, int(round(value / 2) * 2))


def _max_even(limit: int) -> int:
    return max(2, (limit // 2) * 2)


def _clamp_pos(value: int, max_offset: int) -> int:
    return max(0, min(value, max(0, max_offset)))


def _clean_label(label: str, field_name: str) -> str:
    if not isinstance(label, str):
        raise AppError("VALIDATION", f"Label '{field_name}' harus berupa teks.", status=422)
    clean = label.strip().strip("[]")
    if not clean or any(ch in clean for ch in "[]"):
        raise AppError("VALIDATION", f"Label '{field_name}' tidak valid.", status=422)
    return clean


def _check_dimensions(w: int, h: int, label: str) -> None:
    if isinstance(w, bool) or isinstance(h, bool) or not isinstance(w, int) or not isinstance(h, int) or w < 2 or h < 2:
        raise AppError("VALIDATION", f"Dimensi {label} harus bilangan bulat minimal 2x2.", status=422)


def _normalize_params(layout: str, params: dict) -> dict:
    if layout == "stack" and isinstance(params, dict) and "secondary" not in params:
        return validate_layout_params(layout, {**params, "secondary": {"project_id": "_placeholder", "start": 0.0}})
    return validate_layout_params(layout, params)


def _validate_facecam_box(box: dict | None) -> tuple[float, float, float, float]:
    if not box or not isinstance(box, dict) or set(box) != {"x", "y", "w", "h"}:
        raise AppError(
            "VALIDATION",
            "Kotak facecam belum diatur untuk potongan ini. Atur atau deteksi dulu.",
            status=422,
        )
    vals: dict[str, float] = {}
    for k in ("x", "y", "w", "h"):
        v = box[k]
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not 0 <= v <= 1:
            raise AppError("VALIDATION", f"Nilai '{k}' kotak facecam harus angka 0 sampai 1.", status=422)
        vals[k] = float(v)
    if vals["w"] <= 0 or vals["h"] <= 0 or vals["x"] + vals["w"] > 1.0 + 1e-6 or vals["y"] + vals["h"] > 1.0 + 1e-6:
        raise AppError("VALIDATION", "Kotak facecam harus berada di dalam frame dan punya luas.", status=422)
    return vals["x"], vals["y"], vals["w"], vals["h"]


def _box_px(box: dict | None, src_w: int, src_h: int) -> tuple[int, int, int, int]:
    fx, fy, fw, fh = _validate_facecam_box(box)
    bw = min(_even(fw * src_w), _max_even(src_w))
    bh = min(_even(fh * src_h), _max_even(src_h))
    bx = _clamp_pos(round(fx * src_w), src_w - bw)
    by = _clamp_pos(round(fy * src_h), src_h - bh)
    return bw, bh, bx, by


def _overlay_y_expr(y_ratio: float) -> str:
    y_px = round(y_ratio * OUT_H)
    if y_px == 0:
        return "(H-h)/2"
    return f"(H-h)/2+{y_px}" if y_px > 0 else f"(H-h)/2{y_px}"


def _fit_blur_body(
    uid: str,
    *,
    y: float = 0.0,
    scale: float = 1.0,
    normalize_sar: bool = False,
    fast_blur: bool = False,
) -> str:
    fg_w = _even(OUT_W * scale)
    sar = ",setsar=1" if normalize_sar else ""
    y_expr = _overlay_y_expr(y)
    if fast_blur:
        bg_chain = (
            f"scale={PREVIEW_BLUR_W}:{PREVIEW_BLUR_H}:force_original_aspect_ratio=increase,"
            f"crop={PREVIEW_BLUR_W}:{PREVIEW_BLUR_H},boxblur=5:2,scale={OUT_W}:{OUT_H}{sar}"
        )
    else:
        bg_chain = (
            f"scale={OUT_W}:{OUT_H}:force_original_aspect_ratio=increase,"
            f"crop={OUT_W}:{OUT_H},boxblur=20:2{sar}"
        )
    return (
        f"split[bg{uid}][fg{uid}];"
        f"[bg{uid}]{bg_chain}[bgb{uid}];"
        f"[fg{uid}]scale={fg_w}:-2{sar}[fgs{uid}];"
        f"[bgb{uid}][fgs{uid}]overlay=(W-w)/2:{y_expr}"
    )


def _crop_9_16_body(
    src_w: int,
    src_h: int,
    x: float,
    zoom: float,
    uid: str,
    *,
    fast_blur: bool = False,
) -> str:
    max_w, max_h = _max_even(src_w), _max_even(src_h)
    cw = _even(src_h * 9 / 16 / zoom)
    ch = src_h if zoom == 1.0 and src_h % 2 == 0 else min(_even(src_h / zoom), max_h)
    if cw > max_w or ch > max_h:
        return _fit_blur_body(uid, fast_blur=fast_blur)
    if zoom == 1.0 and src_h % 2 == 0:
        cx = crop_x_px(x, src_w, src_h)
        return f"crop={cw}:{src_h}:{cx}:0,scale={OUT_W}:{OUT_H}"
    cx = _clamp_pos(round(x * src_w - cw / 2), src_w - cw)
    cy = _clamp_pos(round((src_h - ch) / 2), src_h - ch)
    return f"crop={cw}:{ch}:{cx}:{cy},scale={OUT_W}:{OUT_H}"


def _cover_crop_chain(sw: int, sh: int, out_w: int, out_h: int, x: float, zoom: float) -> str:
    max_w, max_h = _max_even(sw), _max_even(sh)
    if sh * out_w <= sw * out_h:
        base_w, base_h = sh * out_w / out_h, float(sh)
    else:
        base_w, base_h = float(sw), sw * out_h / out_w
    cw = min(_even(base_w / zoom), max_w)
    ch = min(_even(base_h / zoom), max_h)
    cx = _clamp_pos(round(x * sw - cw / 2), sw - cw)
    cy = _clamp_pos(round((sh - ch) / 2), sh - ch)
    return f"crop={cw}:{ch}:{cx}:{cy},scale={out_w}:{out_h},setsar=1"


def _solid_color(params: dict, background: dict) -> str:
    raw = params.get("color")
    if raw is None and isinstance(background, dict):
        raw = background.get("color")
    color = "#000000" if raw is None else raw
    if not isinstance(color, str) or not _HEX_RE.fullmatch(color):
        raise AppError("VALIDATION", "Warna latar belakang harus format #RRGGBB.", status=422)
    return color


def _fit_solid_chain(in_name: str, out_name: str, params: dict, background: dict, uid: str) -> str:
    fg_w = _even(OUT_W * params["scale"])
    bg_color = _solid_color(params, background)
    y_expr = _overlay_y_expr(params["y"])
    return (
        f"[{in_name}]scale={fg_w}:-2,setsar=1[fgs{uid}];"
        f"color=c={bg_color}:s={OUT_W}x{OUT_H}:r=30[bg{uid}];"
        f"[bg{uid}][fgs{uid}]overlay=(W-w)/2:{y_expr}:shortest=1[{out_name}]"
    )


def _facecam_gameplay_chain(in_name: str, out_name: str, geo: SegmentGeometry, params: dict, uid: str) -> str:
    top_h = min(OUT_H - 2, _even(round(params["split"] * OUT_H)))
    bot_h = OUT_H - top_h
    bw, bh, bx, by = _box_px(geo.facecam_box, geo.src_w, geo.src_h)

    max_w, max_h = _max_even(geo.src_w), _max_even(geo.src_h)
    desired_cw = _even(geo.src_h * OUT_W / bot_h)
    if desired_cw <= max_w:
        cw, ch = desired_cw, max_h
    else:
        cw = max_w
        ch = min(max_h, _even(cw * bot_h / OUT_W))
    cx = _clamp_pos(round(params["game_x"] * geo.src_w - cw / 2), geo.src_w - cw)
    cy = _clamp_pos(round((geo.src_h - ch) / 2), geo.src_h - ch)

    return (
        f"[{in_name}]split[top{uid}][bot{uid}];"
        f"[top{uid}]crop={bw}:{bh}:{bx}:{by},"
        f"scale={OUT_W}:{top_h}:force_original_aspect_ratio=increase,crop={OUT_W}:{top_h},setsar=1[tops{uid}];"
        f"[bot{uid}]crop={cw}:{ch}:{cx}:{cy},scale={OUT_W}:{bot_h},setsar=1[bots{uid}];"
        f"[tops{uid}][bots{uid}]vstack[{out_name}]"
    )


def _stack_chain(
    in_name: str,
    out_name: str,
    geo: SegmentGeometry,
    params: dict,
    secondary_label: str | None,
    secondary_size: tuple[int, int] | None,
    uid: str,
) -> str:
    if secondary_label is None or secondary_size is None:
        raise AppError("VALIDATION", "Layout 'stack' memerlukan secondary_label dan secondary_size.", status=422)
    sec_name = _clean_label(secondary_label, "secondary_label")
    if len(secondary_size) != 2:
        raise AppError("VALIDATION", "secondary_size harus berisi (width, height).", status=422)
    sec_w, sec_h = secondary_size
    _check_dimensions(sec_w, sec_h, "sumber kedua")

    top_h = min(OUT_H - 2, _even(round(params["split"] * OUT_H)))
    bot_h = OUT_H - top_h
    top_cfg, bot_cfg = params["top"], params["bottom"]

    prefix = ""
    top_in, sec_in = in_name, sec_name
    if in_name == sec_name:
        top_in, sec_in = f"stin{uid}", f"stsec{uid}"
        prefix = f"[{in_name}]split[{top_in}][{sec_in}];"

    top_crop = _cover_crop_chain(geo.src_w, geo.src_h, OUT_W, top_h, top_cfg["x"], top_cfg["zoom"])
    bot_crop = _cover_crop_chain(sec_w, sec_h, OUT_W, bot_h, bot_cfg["x"], bot_cfg["zoom"])
    return (
        f"{prefix}"
        f"[{top_in}]{top_crop}[top{uid}];"
        f"[{sec_in}]{bot_crop}[bot{uid}];"
        f"[top{uid}][bot{uid}]vstack[{out_name}]"
    )


def layout_filter(
    geo: SegmentGeometry,
    in_label: str,
    out_label: str,
    *,
    secondary_label: str | None = None,
    secondary_size: tuple[int, int] | None = None,
    uid: str = "0",
    fast_blur: bool = False,
) -> str:
    """Build a complete ``[in]...[out]`` ffmpeg filtergraph chain for ``geo``."""
    in_name = _clean_label(in_label, "in_label")
    out_name = _clean_label(out_label, "out_label")
    _check_dimensions(geo.src_w, geo.src_h, "sumber")
    params = _normalize_params(geo.layout, geo.params)
    tag = str(uid)

    if geo.layout in FACECAM_LAYOUTS:
        _validate_facecam_box(geo.facecam_box)

    if geo.layout in ("face_crop", "gameplay_full"):
        body = _crop_9_16_body(geo.src_w, geo.src_h, params["x"], params["zoom"], tag, fast_blur=fast_blur)
        return f"[{in_name}]{body}[{out_name}]"
    if geo.layout == "fit_blur":
        return f"[{in_name}]{_fit_blur_body(tag, y=params['y'], scale=params['scale'], fast_blur=fast_blur)}[{out_name}]"
    if geo.layout == "fit_solid":
        return _fit_solid_chain(in_name, out_name, params, geo.background, tag)
    if geo.layout == "facecam_gameplay":
        return _facecam_gameplay_chain(in_name, out_name, geo, params, tag)
    if geo.layout == "facecam_full":
        bw, bh, bx, by = _box_px(geo.facecam_box, geo.src_w, geo.src_h)
        return (
            f"[{in_name}]crop={bw}:{bh}:{bx}:{by},"
            f"{_fit_blur_body(tag, normalize_sar=True, fast_blur=fast_blur)}[{out_name}]"
        )
    if geo.layout == "stack":
        return _stack_chain(in_name, out_name, geo, params, secondary_label, secondary_size, tag)

    raise AppError("VALIDATION", f"Layout '{geo.layout}' tidak dikenal.", status=422)
