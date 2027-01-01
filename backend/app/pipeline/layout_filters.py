"""Pure ffmpeg filtergraph geometry builders for all v2 clip layouts."""
import math
import re
from dataclasses import dataclass, field

from app.core.errors import AppError
from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.framing import (
    PixelRect,
    area_cut,
    centre_window,
    clamp_pos,
    crop_window,
    even,
    fit_box,
    max_even,
    split_first_size,
    split_part_sizes,
)
from app.domain.layouts import FACECAM_LAYOUTS, validate_layout_params
from app.pipeline.area_cut_filter import blur_background_chain, cut_chain
from app.pipeline.reframe import crop_x_px

# Canvas of the legacy 9:16 framing; every other canvas arrives as a ``Canvas`` value.
OUT_W, OUT_H = DEFAULT_CANVAS.width, DEFAULT_CANVAS.height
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
    bw = min(even(fw * src_w), max_even(src_w))
    bh = min(even(fh * src_h), max_even(src_h))
    bx = clamp_pos(round(fx * src_w), src_w - bw)
    by = clamp_pos(round(fy * src_h), src_h - bh)
    return bw, bh, bx, by


def _overlay_y_expr(y_ratio: float) -> str:
    y_px = round(y_ratio * OUT_H)
    if y_px == 0:
        return "(H-h)/2"
    return f"(H-h)/2+{y_px}" if y_px > 0 else f"(H-h)/2{y_px}"


def _blur_background_chain(width: int, height: int, *, sar: str, fast_blur: bool) -> str:
    return blur_background_chain(width, height, sar=sar, fast_blur=fast_blur)


def _fit_blur_body(
    uid: str,
    *,
    y: float = 0.0,
    scale: float = 1.0,
    normalize_sar: bool = False,
    fast_blur: bool = False,
) -> str:
    fg_w = even(OUT_W * scale)
    sar = ",setsar=1" if normalize_sar else ""
    y_expr = _overlay_y_expr(y)
    bg_chain = _blur_background_chain(OUT_W, OUT_H, sar=sar, fast_blur=fast_blur)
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
    focus_y: float | None = None,
    fast_blur: bool = False,
) -> str:
    max_w, max_h = max_even(src_w), max_even(src_h)
    cw = even(src_h * 9 / 16 / zoom)
    ch = src_h if zoom == 1.0 and src_h % 2 == 0 else min(even(src_h / zoom), max_h)
    if cw > max_w or ch > max_h:
        return _fit_blur_body(uid, fast_blur=fast_blur)
    if zoom == 1.0 and src_h % 2 == 0:
        cx = crop_x_px(x, src_w, src_h)
        return f"crop={cw}:{src_h}:{cx}:0,scale={OUT_W}:{OUT_H}"
    cx = clamp_pos(round(x * src_w - cw / 2), src_w - cw)
    cy = clamp_pos(round((src_h - ch) * (0.5 if focus_y is None else focus_y)), src_h - ch)
    return f"crop={cw}:{ch}:{cx}:{cy},scale={OUT_W}:{OUT_H}"


def _full_crop_window(src_w: int, src_h: int, full: Canvas, x: float, zoom: float, focus_y: float | None) -> PixelRect | None:
    if not full.legacy_framing:
        return crop_window(src_w, src_h, full.width, full.height, x, zoom, focus_y)
    max_w, max_h = max_even(src_w), max_even(src_h)
    cw = even(src_h * 9 / 16 / zoom)
    ch = src_h if zoom == 1.0 and src_h % 2 == 0 else min(even(src_h / zoom), max_h)
    if cw > max_w or ch > max_h:
        return None
    if zoom == 1.0 and src_h % 2 == 0:
        return PixelRect(cw, src_h, crop_x_px(x, src_w, src_h), 0)
    cx = clamp_pos(round(x * src_w - cw / 2), src_w - cw)
    cy = clamp_pos(round((src_h - ch) * (0.5 if focus_y is None else focus_y)), src_h - ch)
    return PixelRect(cw, ch, cx, cy)


def _fill_body(geo: SegmentGeometry, params: dict, canvas: Canvas, uid: str, *, fast_blur: bool) -> str:
    x, zoom, focus_y = params["x"], params["zoom"], params.get("focus_y")
    if canvas.full is not None:
        win = _full_crop_window(geo.src_w, geo.src_h, canvas.full, x, zoom, focus_y)
        if win is None:
            return _contain_blur_body(fit_box(geo.src_w, geo.src_h, canvas, 0.0, 1.0), canvas, uid, fast_blur=fast_blur)
        cut = area_cut(win, PixelRect(geo.src_w, geo.src_h, 0, 0), canvas.width, canvas.height)
        return cut_chain(cut, canvas.width, canvas.height, uid, fast_blur=fast_blur)
    if canvas.legacy_framing:
        return _crop_9_16_body(geo.src_w, geo.src_h, x, zoom, uid, focus_y=focus_y, fast_blur=fast_blur)
    win = crop_window(geo.src_w, geo.src_h, canvas.width, canvas.height, x, zoom, focus_y)
    return f"crop={win.w}:{win.h}:{win.x}:{win.y},scale={canvas.width}:{canvas.height},setsar=1"


def _contain_blur_body(box: PixelRect, canvas: Canvas, uid: str, *, fast_blur: bool) -> str:
    bg_chain = _blur_background_chain(canvas.width, canvas.height, sar=",setsar=1", fast_blur=fast_blur)
    return (
        f"split[bg{uid}][fg{uid}];"
        f"[bg{uid}]{bg_chain}[bgb{uid}];"
        f"[fg{uid}]scale={box.w}:{box.h},setsar=1[fgs{uid}];"
        f"[bgb{uid}][fgs{uid}]overlay={box.x}:{box.y}"
    )


def _fit_body(geo: SegmentGeometry, params: dict, canvas: Canvas, uid: str, *, fast_blur: bool) -> str:
    y, scale = params["y"], params["scale"]
    if canvas.legacy_framing:
        return _fit_blur_body(uid, y=y, scale=scale, fast_blur=fast_blur)
    return _contain_blur_body(fit_box(geo.src_w, geo.src_h, canvas, y, scale), canvas, uid, fast_blur=fast_blur)


def _facecam_full_body(geo: SegmentGeometry, canvas: Canvas, uid: str, *, fast_blur: bool) -> str:
    bw, bh, bx, by = _box_px(geo.facecam_box, geo.src_w, geo.src_h)
    if canvas.legacy_framing:
        body = _fit_blur_body(uid, normalize_sar=True, fast_blur=fast_blur)
    else:
        body = _contain_blur_body(fit_box(bw, bh, canvas, 0.0, 1.0), canvas, uid, fast_blur=fast_blur)
    return f"crop={bw}:{bh}:{bx}:{by},{body}"


def _cover_crop_chain(sw: int, sh: int, out_w: int, out_h: int, x: float, zoom: float) -> str:
    max_w, max_h = max_even(sw), max_even(sh)
    if sh * out_w <= sw * out_h:
        base_w, base_h = sh * out_w / out_h, float(sh)
    else:
        base_w, base_h = float(sw), sw * out_h / out_w
    cw = min(even(base_w / zoom), max_w)
    ch = min(even(base_h / zoom), max_h)
    cx = clamp_pos(round(x * sw - cw / 2), sw - cw)
    cy = clamp_pos(round((sh - ch) / 2), sh - ch)
    return f"crop={cw}:{ch}:{cx}:{cy},scale={out_w}:{out_h},setsar=1"


def _solid_color(params: dict, background: dict) -> str:
    raw = params.get("color")
    if raw is None and isinstance(background, dict):
        raw = background.get("color")
    color = "#000000" if raw is None else raw
    if not isinstance(color, str) or not _HEX_RE.fullmatch(color):
        raise AppError("VALIDATION", "Warna latar belakang harus format #RRGGBB.", status=422)
    return color


def _fit_solid_chain(
    in_name: str, out_name: str, geo: SegmentGeometry, params: dict, canvas: Canvas, uid: str
) -> str:
    bg_color = _solid_color(params, geo.background)
    if canvas.legacy_framing:
        fg_size = f"{even(OUT_W * params['scale'])}:-2"
        position = f"(W-w)/2:{_overlay_y_expr(params['y'])}"
    else:
        box = fit_box(geo.src_w, geo.src_h, canvas, params["y"], params["scale"])
        fg_size, position = f"{box.w}:{box.h}", f"{box.x}:{box.y}"
    return (
        f"[{in_name}]scale={fg_size},setsar=1[fgs{uid}];"
        f"color=c={bg_color}:s={canvas.width}x{canvas.height}:r=30[bg{uid}];"
        f"[bg{uid}][fgs{uid}]overlay={position}:shortest=1[{out_name}]"
    )


def _split_parts(split: float, canvas: Canvas) -> tuple[tuple[int, int], tuple[int, int], str]:
    """Sizes of the first (top or left) and second part, and the ffmpeg filter that joins them."""
    if canvas.is_wide:
        first = split_first_size(split, canvas.width)
        return (first, canvas.height), (canvas.width - first, canvas.height), "hstack"
    first = split_first_size(split, canvas.height)
    return (canvas.width, first), (canvas.width, canvas.height - first), "vstack"


def _legacy_game_window(src_w: int, src_h: int, bot_h: int, game_x: float) -> PixelRect:
    max_w, max_h = max_even(src_w), max_even(src_h)
    desired_cw = even(src_h * OUT_W / bot_h)
    if desired_cw <= max_w:
        cw, ch = desired_cw, max_h
    else:
        cw = max_w
        ch = min(max_h, even(cw * bot_h / OUT_W))
    cx = clamp_pos(round(game_x * src_w - cw / 2), src_w - cw)
    cy = clamp_pos(round((src_h - ch) / 2), src_h - ch)
    return PixelRect(cw, ch, cx, cy)


def _facecam_gameplay_chain(
    in_name: str, out_name: str, geo: SegmentGeometry, params: dict, canvas: Canvas, uid: str, *, fast_blur: bool = False
) -> str:
    (cam_w, cam_h), (game_w, game_h), join = _split_parts(params["split"], canvas)
    bw, bh, bx, by = _box_px(geo.facecam_box, geo.src_w, geo.src_h)
    if canvas.full is not None:
        (fcam_w, fcam_h), (fgame_w, fgame_h), _ = _split_parts(params["split"], canvas.full)
        cam_local = crop_window(bw, bh, fcam_w, fcam_h, 0.5, 1.0, focus_y=0.5)
        cam_cut = area_cut(
            PixelRect(cam_local.w, cam_local.h, bx + cam_local.x, by + cam_local.y),
            PixelRect(bw, bh, bx, by), cam_w, cam_h,
        )
        game_win = (
            _legacy_game_window(geo.src_w, geo.src_h, fgame_h, params["game_x"])
            if canvas.full.legacy_framing
            else crop_window(geo.src_w, geo.src_h, fgame_w, fgame_h, params["game_x"], 1.0)
        )
        game_cut = area_cut(game_win, PixelRect(geo.src_w, geo.src_h, 0, 0), game_w, game_h)
        return (
            f"[{in_name}]split[top{uid}][bot{uid}];"
            f"[top{uid}]{cut_chain(cam_cut, cam_w, cam_h, f'{uid}c', fast_blur=fast_blur)}[tops{uid}];"
            f"[bot{uid}]{cut_chain(game_cut, game_w, game_h, f'{uid}g', fast_blur=fast_blur)}[bots{uid}];"
            f"[tops{uid}][bots{uid}]{join}[{out_name}]"
        )
    if canvas.legacy_framing:
        game = _legacy_game_window(geo.src_w, geo.src_h, game_h, params["game_x"])
    else:
        game = crop_window(geo.src_w, geo.src_h, game_w, game_h, params["game_x"], 1.0)
    return (
        f"[{in_name}]split[top{uid}][bot{uid}];"
        f"[top{uid}]crop={bw}:{bh}:{bx}:{by},"
        f"scale={cam_w}:{cam_h}:force_original_aspect_ratio=increase,crop={cam_w}:{cam_h},setsar=1[tops{uid}];"
        f"[bot{uid}]crop={game.w}:{game.h}:{game.x}:{game.y},scale={game_w}:{game_h},setsar=1[bots{uid}];"
        f"[tops{uid}][bots{uid}]{join}[{out_name}]"
    )


def _stack_chain(
    in_name: str,
    out_name: str,
    geo: SegmentGeometry,
    params: dict,
    secondary_label: str | None,
    secondary_size: tuple[int, int] | None,
    canvas: Canvas,
    uid: str,
    *,
    fast_blur: bool = False,
) -> str:
    if secondary_label is None or secondary_size is None:
        raise AppError("VALIDATION", "Layout 'stack' memerlukan secondary_label dan secondary_size.", status=422)
    sec_name = _clean_label(secondary_label, "secondary_label")
    if len(secondary_size) != 2:
        raise AppError("VALIDATION", "secondary_size harus berisi (width, height).", status=422)
    sec_w, sec_h = secondary_size
    _check_dimensions(sec_w, sec_h, "sumber kedua")

    top_size, bot_size, join = _split_parts(params["split"], canvas)
    top_cfg, bot_cfg = params["top"], params["bottom"]

    prefix = ""
    top_in, sec_in = in_name, sec_name
    if in_name == sec_name:
        top_in, sec_in = f"stin{uid}", f"stsec{uid}"
        prefix = f"[{in_name}]split[{top_in}][{sec_in}];"

    if canvas.full is not None:
        ftop_size, fbot_size, _ = _split_parts(params["split"], canvas.full)
        top_win = crop_window(geo.src_w, geo.src_h, *ftop_size, top_cfg["x"], top_cfg["zoom"], focus_y=0.5)
        bot_win = crop_window(sec_w, sec_h, *fbot_size, bot_cfg["x"], bot_cfg["zoom"], focus_y=0.5)
        top_crop = cut_chain(area_cut(top_win, PixelRect(geo.src_w, geo.src_h, 0, 0), *top_size), *top_size, f"{uid}t", fast_blur=fast_blur)
        bot_crop = cut_chain(area_cut(bot_win, PixelRect(sec_w, sec_h, 0, 0), *bot_size), *bot_size, f"{uid}b", fast_blur=fast_blur)
    else:
        top_crop = _cover_crop_chain(geo.src_w, geo.src_h, *top_size, top_cfg["x"], top_cfg["zoom"])
        bot_crop = _cover_crop_chain(sec_w, sec_h, *bot_size, bot_cfg["x"], bot_cfg["zoom"])
    return (
        f"{prefix}"
        f"[{top_in}]{top_crop}[top{uid}];"
        f"[{sec_in}]{bot_crop}[bot{uid}];"
        f"[top{uid}][bot{uid}]{join}[{out_name}]"
    )


def _people_split_chain(
    in_name: str, out_name: str, geo: SegmentGeometry, params: dict, canvas: Canvas, uid: str, *, fast_blur: bool = False
) -> str:
    people = params["people"]
    count = len(people)
    full_sizes = split_part_sizes(count, canvas.full) if canvas.full is not None else None
    cuts = []
    for index, (person, (part_w, part_h)) in enumerate(zip(people, split_part_sizes(count, canvas), strict=True)):
        if full_sizes is not None:
            fw, fh = full_sizes[index]
            win = centre_window(geo.src_w, geo.src_h, fw, fh, person["x"], person["y"], person["zoom"])
            cut = area_cut(win, PixelRect(geo.src_w, geo.src_h, 0, 0), part_w, part_h)
            cuts.append(f"[p{uid}_{index}]{cut_chain(cut, part_w, part_h, f'{uid}_{index}', fast_blur=fast_blur)}[q{uid}_{index}];")
        else:
            win = centre_window(geo.src_w, geo.src_h, part_w, part_h, person["x"], person["y"], person["zoom"])
            cuts.append(f"[p{uid}_{index}]crop={win.w}:{win.h}:{win.x}:{win.y},scale={part_w}:{part_h},setsar=1[q{uid}_{index}];")
    inputs = "".join(f"[p{uid}_{index}]" for index in range(count))
    parts = "".join(f"[q{uid}_{index}]" for index in range(count))
    join = "hstack" if canvas.is_wide else "vstack"
    return f"[{in_name}]split={count}{inputs};{''.join(cuts)}{parts}{join}=inputs={count}[{out_name}]"


def layout_filter(
    geo: SegmentGeometry,
    in_label: str,
    out_label: str,
    *,
    secondary_label: str | None = None,
    secondary_size: tuple[int, int] | None = None,
    uid: str = "0",
    fast_blur: bool = False,
    canvas: Canvas = DEFAULT_CANVAS,
) -> str:
    """Build a complete ``[in]...[out]`` ffmpeg filtergraph chain that fills ``canvas`` with ``geo``.

    A ``legacy_framing`` canvas (9:16) keeps the pre-V20 graph character for character.
    """
    in_name = _clean_label(in_label, "in_label")
    out_name = _clean_label(out_label, "out_label")
    _check_dimensions(geo.src_w, geo.src_h, "sumber")
    params = _normalize_params(geo.layout, geo.params)
    tag = str(uid)

    if geo.layout in FACECAM_LAYOUTS:
        _validate_facecam_box(geo.facecam_box)

    if geo.layout in ("face_crop", "gameplay_full"):
        return f"[{in_name}]{_fill_body(geo, params, canvas, tag, fast_blur=fast_blur)}[{out_name}]"
    if geo.layout == "fit_blur":
        return f"[{in_name}]{_fit_body(geo, params, canvas, tag, fast_blur=fast_blur)}[{out_name}]"
    if geo.layout == "fit_solid":
        return _fit_solid_chain(in_name, out_name, geo, params, canvas, tag)
    if geo.layout == "facecam_gameplay":
        return _facecam_gameplay_chain(in_name, out_name, geo, params, canvas, tag, fast_blur=fast_blur)
    if geo.layout == "facecam_full":
        return f"[{in_name}]{_facecam_full_body(geo, canvas, tag, fast_blur=fast_blur)}[{out_name}]"
    if geo.layout == "stack":
        return _stack_chain(in_name, out_name, geo, params, secondary_label, secondary_size, canvas, tag, fast_blur=fast_blur)
    if geo.layout == "people_split":
        return _people_split_chain(in_name, out_name, geo, params, canvas, tag, fast_blur=fast_blur)

    raise AppError("VALIDATION", f"Layout '{geo.layout}' tidak dikenal.", status=422)
