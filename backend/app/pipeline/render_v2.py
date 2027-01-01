"""Multi-piece v2 render command builder and execution (all seven layouts, secondaries, overlays, logo)."""
import math
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from app.core.config import BACKEND_DIR
from app.core.errors import AppError
from app.domain.canvas import DEFAULT_CANVAS, Canvas, picture_canvas
from app.domain.color_filter import is_neutral, lutyuv_filter
from app.domain.framing import preview_size
from app.domain.video_effects import JoinTransition, frame_index
from app.pipeline.area_cut_filter import backdrop_filters
from app.pipeline.audio_mix import AUDIO_RATE, AudioMix, audio_mix_filters
from app.pipeline.cover_image import cover_overlay
from app.pipeline.command_file import runnable_command
from app.pipeline.hdr import hdr_to_sdr
from app.pipeline.layout_filters import SegmentGeometry, layout_filter
from app.pipeline.render import (
    RenderError,
    escape_filter_path,
    finalize_output,
    run_ffmpeg,
)
from app.pipeline.sticker_anim import bounded_image_loop_filters, sticker_filter_chain
from app.pipeline.video_effects import video_fx_filters

TARGET_FPS = 30
JOIN_FADE_SEC = 0.03
LOGO_MARGIN_PX = 48
EXACT_FRAME_PAD_STOP_S = 0.2
PREVIEW_ZERO_LOCAL_FALLBACK_S = 0.05
PREVIEW_LOOP_PAD_S = 0.5
PREVIEW_GRID_EPS_S = 1e-6
PREVIEW_END_TOL_S = 0.002
# loudnorm reads blocks of 100 ms. An incomplete last block makes the timestamps jump 3 s before the end, so it is
# filled with silence first. Numbering the samples again (asetpts=N/SR/TB) would also close gaps the source really has.
_LOUDNORM_BLOCK_SAMPLES = AUDIO_RATE // 10
# Also used for intros and outros: only video with the same settings can be joined without encoding it again.
FINAL_VIDEO_ARGS = ("-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p")
_LOUDNORM = f"asetnsamples=n={_LOUDNORM_BLOCK_SAMPLES}:p=1,loudnorm=I=-14:TP=-1.5:LRA=11"
# loudnorm measures sound under 3 s as a whole and raises silence without limit, which gives samples that are not
# numbers. The sound may be up to 1 s shorter than the clip (see finalize_output). Other samples stay as they are.
_LOUDNORM_GUARD_BELOW_S = 4.0
_BROKEN_TO_SILENCE = "aeval=" + "|".join(
    f"if(isnan(val({ch}))+isinf(val({ch}))\\,0\\,val({ch}))" for ch in (0, 1)) + ":c=same"


PREVIEW_W, PREVIEW_H = preview_size(DEFAULT_CANVAS)


@dataclass(frozen=True)
class PreviewWindow:
    """Clip-timeline sub-window ``[start, end)`` (seconds) for fast preview rendering."""

    start: float
    end: float


LOGO_ANCHORS: dict[str, str] = {
    "top-left": f"{LOGO_MARGIN_PX}:{LOGO_MARGIN_PX}",
    "top-right": f"W-w-{LOGO_MARGIN_PX}:{LOGO_MARGIN_PX}",
    "bottom-left": f"{LOGO_MARGIN_PX}:H-h-{LOGO_MARGIN_PX}",
    "bottom-right": f"W-w-{LOGO_MARGIN_PX}:H-h-{LOGO_MARGIN_PX}",
    "top-center": f"(W-w)/2:{LOGO_MARGIN_PX}",
}


@dataclass(frozen=True)
class PieceInput:
    """One trimmed piece from a source video file (source-local times)."""

    path: Path
    start: float
    end: float
    width: int
    height: int
    has_audio: bool = True
    hdr_transfer: str | None = None  # HLG or PQ in the words of ffprobe


@dataclass(frozen=True)
class SecondaryInput:
    """Secondary video source referenced by ``stack`` segments."""

    path: Path
    start: float
    width: int
    height: int
    hdr_transfer: str | None = None


@dataclass(frozen=True)
class SegmentSpec:
    """One layout segment on the clip's output timeline."""

    start: float
    end: float
    piece_index: int
    layout: str
    params: dict = field(default_factory=dict)
    facecam_box: dict | None = None
    background: dict = field(default_factory=lambda: {"type": "blur", "color": "#000000"})
    secondary_index: int | None = None
    color: dict | None = None


@dataclass(frozen=True)
class PngOverlay:
    """Timed PNG sticker/emoji overlay; ``x``/``y`` are fractions of the canvas, sizes are px."""

    path: Path
    x: float
    y: float
    size: int
    start: float
    end: float
    rotation: float = 0.0
    height: int | None = None
    opacity: float = 1.0
    in_type: str = "none"
    out_type: str = "none"
    legacy: bool = True
    keyframes: tuple[dict, ...] = ()


@dataclass(frozen=True)
class LogoInput:
    """Persistent watermark logo overlay."""

    path: Path
    anchor: str
    size: int
    opacity: float = 1.0
    top: int = 0


@dataclass(frozen=True)
class Backdrop:
    """Optional ``panel.ass`` overlay and panel height above the picture area (V25c)."""

    ass_path: Path
    top: int = 0


@dataclass(frozen=True)
class VideoFx:
    """Clip-level V15d zoom blocks and resolved join transitions."""

    effects: tuple[dict, ...]
    transitions: tuple[JoinTransition, ...]


@dataclass(frozen=True)
class RenderSpec:
    """Complete, DB-free specification for rendering one v2 clip."""

    pieces: list[PieceInput]
    secondaries: list[SecondaryInput] = field(default_factory=list)
    segments: list[SegmentSpec] = field(default_factory=list)
    ass_path: Path | None = None
    fonts_dir: Path = BACKEND_DIR / "assets" / "fonts"
    png_overlays: list[PngOverlay] = field(default_factory=list)
    logo: LogoInput | None = None
    video_fx: VideoFx | None = None
    audio_mix: AudioMix | None = None
    canvas: Canvas = DEFAULT_CANVAS
    cover_path: Path | None = None  # finished cover for the first frames
    backdrop: Backdrop | None = None

    @property
    def picture_canvas(self) -> Canvas:
        return picture_canvas(self.canvas, self.backdrop.top if self.backdrop is not None else 0)

    @property
    def duration(self) -> float:
        return _r(sum(p.end - p.start for p in self.pieces))


def _r(value: float) -> float:
    return round(value, 3) + 0.0


def _fmt(value: float, decimals: int = 3) -> str:
    rounded = round(value, decimals) + 0.0
    s = f"{rounded:.{decimals}f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def _is_valid_index(value: object, length: int) -> bool:
    return not isinstance(value, bool) and isinstance(value, int) and 0 <= value < length


def _validate_finite(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise AppError("VALIDATION", f"Nilai '{name}' harus berupa angka valid.", status=422)
    return float(value)


def _validate_spec(spec: RenderSpec) -> tuple[list[float], list[SegmentSpec]]:
    if not spec.pieces:
        raise AppError("VALIDATION", "Klip harus memiliki minimal satu potongan.", status=422)
    if not spec.segments:
        raise AppError("VALIDATION", "Klip harus memiliki minimal satu segmen layout.", status=422)

    offsets: list[float] = []
    acc = 0.0
    for idx, piece in enumerate(spec.pieces):
        start = _validate_finite(piece.start, f"pieces[{idx}].start")
        end = _validate_finite(piece.end, f"pieces[{idx}].end")
        if start < 0 or end <= start:
            raise AppError("VALIDATION", f"Rentang waktu potongan {idx} tidak valid.", status=422)
        offsets.append(_r(acc))
        acc += end - start

    segments = sorted(spec.segments, key=lambda s: (s.start, s.end))
    for idx, seg in enumerate(segments):
        if not _is_valid_index(seg.piece_index, len(spec.pieces)):
            raise AppError("VALIDATION", f"piece_index segmen {idx} di luar jangkauan.", status=422)
        s_start = _validate_finite(seg.start, f"segments[{idx}].start")
        s_end = _validate_finite(seg.end, f"segments[{idx}].end")
        if _r(s_end - s_start) <= 0:
            raise AppError("VALIDATION", f"Durasi segmen {idx} harus lebih besar dari nol.", status=422)
        piece = spec.pieces[seg.piece_index]
        piece_dur = _r(piece.end - piece.start)
        local_start = _r(s_start - offsets[seg.piece_index])
        local_end = _r(s_end - offsets[seg.piece_index])
        if local_start < -0.002 or local_end > piece_dur + 0.002:
            raise AppError("VALIDATION", f"Segmen {idx} keluar dari rentang potongan {seg.piece_index}.", status=422)
        if _r(min(piece_dur, local_end) - max(0.0, local_start)) <= 0:
            raise AppError("VALIDATION", f"Durasi segmen {idx} di dalam potongan {seg.piece_index} tidak valid.", status=422)
        if seg.layout == "stack" and seg.secondary_index is None:
            raise AppError("VALIDATION", "Layout 'stack' memerlukan secondary_index.", status=422)
        if seg.secondary_index is not None:
            if seg.layout != "stack":
                raise AppError("VALIDATION", "secondary_index hanya berlaku untuk layout 'stack'.", status=422)
            if not _is_valid_index(seg.secondary_index, len(spec.secondaries)):
                raise AppError("VALIDATION", f"secondary_index segmen {idx} di luar jangkauan.", status=422)
            sec = spec.secondaries[seg.secondary_index]
            if _validate_finite(sec.start, f"secondaries[{seg.secondary_index}].start") < 0:
                raise AppError("VALIDATION", "Waktu mulai sumber kedua tidak boleh negatif.", status=422)

    total_dur = _r(acc)
    if abs(segments[0].start) > 0.002:
        raise AppError("VALIDATION", "Segmen layout harus dimulai dari awal klip (0 s).", status=422)
    if abs(segments[-1].end - total_dur) > 0.002:
        raise AppError("VALIDATION", "Segmen layout harus mencakup akhir klip secara penuh.", status=422)
    for idx, (prev, seg) in enumerate(zip(segments, segments[1:]), start=1):
        if seg.start < prev.end - 0.002:
            raise AppError("VALIDATION", f"Segmen layout {idx} tumpang tindih dengan segmen sebelumnya.", status=422)
        if seg.start > prev.end + 0.002:
            raise AppError("VALIDATION", f"Ada celah antar segmen layout sebelum segmen {idx}.", status=422)
    if len({seg.piece_index for seg in segments}) != len(spec.pieces):
        raise AppError("VALIDATION", "Setiap potongan harus memiliki minimal satu segmen layout.", status=422)

    if spec.logo is not None:
        if spec.logo.anchor not in LOGO_ANCHORS:
            raise AppError("VALIDATION", f"Anchor logo '{spec.logo.anchor}' tidak dikenal.", status=422)
        if isinstance(spec.logo.size, bool) or not isinstance(spec.logo.size, int) or spec.logo.size <= 0:
            raise AppError("VALIDATION", "Ukuran logo harus bilangan bulat positif.", status=422)
        opacity = _validate_finite(spec.logo.opacity, "logo.opacity")
        if not 0.0 <= opacity <= 1.0:
            raise AppError("VALIDATION", "Opasitas logo harus antara 0 dan 1.", status=422)

    for idx, ov in enumerate(spec.png_overlays):
        if isinstance(ov.size, bool) or not isinstance(ov.size, int) or ov.size <= 0:
            raise AppError("VALIDATION", f"Ukuran overlay {idx} harus bilangan bulat positif.", status=422)
        _validate_finite(ov.x, f"png_overlays[{idx}].x")
        _validate_finite(ov.y, f"png_overlays[{idx}].y")
        _validate_finite(ov.rotation, f"png_overlays[{idx}].rotation")
        ov_start = _validate_finite(ov.start, f"png_overlays[{idx}].start")
        ov_end = _validate_finite(ov.end, f"png_overlays[{idx}].end")
        if ov_end <= ov_start:
            raise AppError("VALIDATION", f"Rentang waktu overlay {idx} tidak valid.", status=422)

    return offsets, segments


def _piece_join_bounds(segments: list[SegmentSpec]) -> tuple[dict[int, int], dict[int, int]]:
    first_in_piece: dict[int, int] = {}
    last_in_piece: dict[int, int] = {}
    for idx, seg in enumerate(segments):
        if seg.piece_index not in first_in_piece:
            first_in_piece[seg.piece_index] = idx
        last_in_piece[seg.piece_index] = idx
    return first_in_piece, last_in_piece


def _segment_audio_filter(
    seg_idx: int,
    seg: SegmentSpec,
    piece: PieceInput,
    local_start: float,
    local_end: float,
    piece_count: int,
    first_in_piece: dict[int, int],
    last_in_piece: dict[int, int],
    *,
    exact_length: bool = False,
) -> str:
    seg_dur = _r(local_end - local_start)
    if piece.has_audio:
        chain = (
            f"[{seg.piece_index}:a]"
            f"atrim=start={_fmt(local_start)}:end={_fmt(local_end)},"
            f"asetpts=PTS-STARTPTS,"
            f"aresample={AUDIO_RATE},aformat=channel_layouts=stereo"
        )
    else:
        chain = f"anullsrc=r={AUDIO_RATE}:cl=stereo,atrim=duration={_fmt(seg_dur)},asetpts=PTS-STARTPTS"

    if exact_length:  # the source's sound can end before its picture; everything after it would move forward
        chain += f",apad=whole_dur={_fmt(seg_dur)},atrim=duration={_fmt(seg_dur)}"

    if piece_count > 1:
        fade_d = min(JOIN_FADE_SEC, _r(seg_dur / 2))
        if fade_d > 0:
            fade_d_s = _fmt(fade_d)
            if seg.piece_index > 0 and first_in_piece.get(seg.piece_index) == seg_idx:
                chain += f",afade=t=in:st=0:d={fade_d_s}"
            if seg.piece_index < piece_count - 1 and last_in_piece.get(seg.piece_index) == seg_idx:
                fade_st = max(0.0, _r(seg_dur - fade_d))
                chain += f",afade=t=out:st={_fmt(fade_st)}:d={fade_d_s}"

    return f"{chain}[a{seg_idx}]"


def _voice_loudness(duration: float) -> str:
    guard = f",{_BROKEN_TO_SILENCE}" if duration < _LOUDNORM_GUARD_BELOW_S else ""
    return f"{_LOUDNORM}{guard},aresample={AUDIO_RATE}"


def _hdr_chain(transfer: str | None) -> str:
    """Before the layout and the color filter, which expect ordinary video. Frames nobody sees are dropped first."""
    return f",fps={TARGET_FPS},{hdr_to_sdr(transfer)},format=yuv420p" if transfer else ""


def _segment_video_filters(
    seg_idx: int,
    seg: SegmentSpec,
    piece: PieceInput,
    local_start: float,
    local_end: float,
    sec: SecondaryInput | None,
    sec_input_idx: int | None,
    canvas: Canvas,
    *,
    piece_input_idx: int | None = None,
    fast_blur: bool = False,
    exact_frames: int | None = None,
    pad_stop_s: float = EXACT_FRAME_PAD_STOP_S,
) -> list[str]:
    filters: list[str] = []
    v_in_idx = seg.piece_index if piece_input_idx is None else piece_input_idx
    pre_fps = f",fps={TARGET_FPS},setsar=1" if seg.layout in ("stack", "fit_solid") else ""
    color_chain = (
        f",scale=out_range=tv,format=yuv420p,{lutyuv_filter(seg.color)}"
        if seg.color is not None and not is_neutral(seg.color)
        else ""
    )
    filters.append(
        f"[{v_in_idx}:v]"
        f"trim=start={_fmt(local_start)}:end={_fmt(local_end)},"
        f"setpts=PTS-STARTPTS{pre_fps}{_hdr_chain(piece.hdr_transfer)}{color_chain}[vin{seg_idx}]"
    )

    sec_label: str | None = None
    sec_size: tuple[int, int] | None = None
    if sec is not None and sec_input_idx is not None:
        seg_dur_s = _fmt(local_end - local_start)
        sec_label = f"sec{seg_idx}"
        sec_size = (sec.width, sec.height)
        filters.append(
            f"[{sec_input_idx}:v]"
            f"tpad=stop_mode=clone:stop_duration={seg_dur_s},"
            f"trim=duration={seg_dur_s},setpts=PTS-STARTPTS,"
            f"fps={TARGET_FPS},setsar=1{_hdr_chain(sec.hdr_transfer)}{color_chain}[{sec_label}]"
        )

    geo = SegmentGeometry(
        layout=seg.layout,
        params=seg.params,
        src_w=piece.width,
        src_h=piece.height,
        facecam_box=seg.facecam_box,
        background=seg.background,
    )
    filters.append(
        layout_filter(
            geo,
            f"vin{seg_idx}",
            f"vraw{seg_idx}",
            secondary_label=sec_label,
            secondary_size=sec_size,
            uid=str(seg_idx),
            fast_blur=fast_blur,
            canvas=canvas,
        )
    )
    if exact_frames is not None:
        filters.append(
            f"[vraw{seg_idx}]fps={TARGET_FPS},setsar=1,"
            f"tpad=stop_mode=clone:stop_duration={_fmt(pad_stop_s)},trim=end_frame={exact_frames}[v{seg_idx}]"
        )
    else:
        filters.append(f"[vraw{seg_idx}]fps={TARGET_FPS},setsar=1[v{seg_idx}]")
    return filters


def _overlay_time_window(
    ov: PngOverlay,
    win_start: float | None,
    win_end: float | None,
    *,
    fps: int = TARGET_FPS,
    base_ticks_override: int | None = None,
) -> tuple[float, float, int, float]:
    """Return ``(eff_start, eff_dur, frame_offset, grid_origin)`` aligned to video frame grid."""
    origin = 0.0 if win_start is None else win_start
    # [vc] has TB=1/fps, so [vc]setpts=PTS+w_start/TB truncates w_start*fps ticks toward zero.
    base_ticks = (
        base_ticks_override
        if base_ticks_override is not None
        else (0 if win_start is None else int(math.floor(win_start * fps + 1e-6)))
    )
    t_lo = ov.start if win_start is None or win_end is None else max(ov.start, win_start)
    t_hi = ov.end if win_start is None or win_end is None else min(ov.end, win_end)
    if t_hi <= t_lo:
        return origin, 0.04, 0, origin
    frame_offset = max(0, math.ceil(t_lo * fps - base_ticks - 1e-6))
    t_first = (base_ticks + frame_offset) / fps
    eff_dur = max(0.04, _r(t_hi - t_first + 0.05))
    return t_first, eff_dur, frame_offset, origin


def _overlay_filters(
    spec: RenderSpec,
    cur_v: str,
    logo_idx: int | None,
    overlay_start_idx: int,
    total_dur_s: str,
    *,
    pts_shift_s: str | None = None,
    win_start: float | None = None,
    win_end: float | None = None,
    grid_ticks: int | None = None,
) -> tuple[list[str], str]:
    parts: list[str] = []
    shift = f",setpts=PTS+{pts_shift_s}/TB" if pts_shift_s is not None else ""
    shortest = ":shortest=1" if pts_shift_s is not None else ""
    if spec.logo is not None and logo_idx is not None:
        logo_chain = f"[{logo_idx}:v]scale={spec.logo.size}:-1,format=rgba"
        if spec.logo.opacity < 1.0:
            logo_chain += f",colorchannelmixer=aa={_fmt(spec.logo.opacity)}"
        parts.append(f"{logo_chain}{shift}[logo]")
        pos = LOGO_ANCHORS[spec.logo.anchor]
        if spec.logo.top > 0 and spec.logo.anchor.startswith("top-"):
            pos = pos.replace(f":{LOGO_MARGIN_PX}", f":{spec.logo.top + LOGO_MARGIN_PX}")
        parts.append(f"[{cur_v}][logo]overlay={pos}:enable='between(t,0,{total_dur_s})'{shortest}[vl]")
        cur_v = "vl"

    for ov_i, ov in enumerate(spec.png_overlays):
        in_idx = overlay_start_idx + ov_i
        next_v = f"vov{ov_i}"
        eff_start, eff_dur, frame_offset, grid_origin = _overlay_time_window(
            ov, win_start, win_end, base_ticks_override=grid_ticks
        )
        if ov.legacy:
            ov_chain = f"[{in_idx}:v]scale={ov.size}:-1,format=rgba"
            if ov.rotation != 0.0:
                rad = _fmt(math.radians(ov.rotation), 6)
                ov_chain += f",rotate={rad}:c=none:ow='rotw({rad})':oh='roth({rad})'"
            ov_chain += (
                f",{bounded_image_loop_filters(eff_start, eff_dur, fps=TARGET_FPS, frame_offset=frame_offset, grid_origin=grid_origin, grid_ticks=grid_ticks)}"
            )
            parts.append(f"{ov_chain}[ov{ov_i}]")
            cx, cy = round(ov.x * spec.canvas.width), round(ov.y * spec.canvas.height)
            parts.append(
                f"[{cur_v}][ov{ov_i}]overlay=x={cx}-w/2:y={cy}-h/2:"
                f"enable='between(t,{_fmt(ov.start)},{_fmt(ov.end)})':eof_action=pass[{next_v}]"
            )
        else:
            stk_parts, out_label, x_expr, y_expr = sticker_filter_chain(
                in_idx,
                ov_i,
                ov,
                eff_start=eff_start,
                eff_dur=eff_dur,
                fps=TARGET_FPS,
                frame_offset=frame_offset,
                grid_origin=grid_origin,
                grid_ticks=grid_ticks,
                canvas=spec.canvas,
            )
            parts.extend(stk_parts)
            parts.append(
                f"[{cur_v}][{out_label}]overlay=x='{x_expr}':y='{y_expr}':"
                f"enable='between(t,{_fmt(ov.start)},{_fmt(ov.end)})':eof_action=pass[{next_v}]"
            )
        cur_v = next_v

    return parts, cur_v


def _add_cover(spec: RenderSpec, cmd: list[str], parts: list[str], base: str) -> str:
    """Lay the cover over ``[base]``. It is the last input, so no other input changes its number."""
    if spec.cover_path is None:
        return base
    parts.extend(cover_overlay(cmd.count("-i"), base, "vcover", spec.canvas))
    cmd.extend(["-i", str(spec.cover_path)])
    return "vcover"


def _build_preview_command_v2(
    spec: RenderSpec,
    out_partial: Path,
    offsets: list[float],
    segments: list[SegmentSpec],
    window: PreviewWindow,
) -> list[str]:
    w_start = _r(_validate_finite(window.start, "window.start"))
    w_end = _r(_validate_finite(window.end, "window.end"))
    total_dur = spec.duration
    if w_start < 0 or w_end <= w_start or w_start >= total_dur or w_end > total_dur + PREVIEW_END_TOL_S:
        raise AppError("VALIDATION", "Rentang waktu jendela pratinjau tidak valid.", status=422)
    w_end = min(total_dur, w_end)
    has_fx = spec.video_fx is not None
    has_kf = any(bool(ov.keyframes) for ov in spec.png_overlays)
    use_grid = has_fx or has_kf
    k_win_start = int(math.floor(w_start * TARGET_FPS + PREVIEW_GRID_EPS_S)) if use_grid else 0
    k_win_end = max(k_win_start + 1, frame_index(w_end)) if use_grid else 0
    if use_grid:
        w_start = k_win_start / TARGET_FPS
    win_dur = _r(w_end - w_start)
    if win_dur <= 0:
        raise AppError("VALIDATION", "Durasi jendela pratinjau harus lebih besar dari nol.", status=422)

    cmd: list[str] = ["ffmpeg", "-hide_banner", "-y"]
    piece_map: dict[int, tuple[int, float, float]] = {}
    kept_pieces = 0
    for piece_idx, piece in enumerate(spec.pieces):
        p_clip_start = offsets[piece_idx]
        p_clip_end = _r(p_clip_start + (piece.end - piece.start))
        inter_start = max(w_start, p_clip_start)
        inter_end = min(w_end, p_clip_end)
        if _r(inter_end - inter_start) <= 0:
            continue
        in_start = _r(piece.start + (inter_start - p_clip_start))
        in_end = _r(piece.start + (inter_end - p_clip_start))
        cmd.extend(["-ss", _fmt(in_start), "-to", _fmt(in_end), "-i", str(piece.path)])
        piece_map[piece_idx] = (kept_pieces, inter_start, _r(in_end - in_start))
        kept_pieces += 1

    win_segments: list[tuple[SegmentSpec, int, float, float, float, int | None]] = []
    for seg in segments:
        if has_fx:
            seg_f0 = frame_index(seg.start)
            seg_f1 = frame_index(seg.end)
            win_f0 = max(k_win_start, seg_f0)
            win_f1 = min(k_win_end, seg_f1)
            if win_f1 <= win_f0:
                continue
            seg_inter_start = win_f0 / TARGET_FPS
            seg_inter_end = win_f1 / TARGET_FPS
            seg_exact_frames: int | None = win_f1 - win_f0
        else:
            seg_inter_start = max(w_start, seg.start)
            seg_inter_end = min(w_end, seg.end)
            if _r(seg_inter_end - seg_inter_start) <= 0:
                continue
            seg_exact_frames = None
        mapped = piece_map.get(seg.piece_index)
        if mapped is None:
            continue
        in_idx, p_inter_start, p_in_dur = mapped
        local_start = max(0.0, _r(seg_inter_start - p_inter_start))
        local_end = min(p_in_dur, _r(seg_inter_end - p_inter_start))
        if has_fx and _r(local_end - local_start) <= 0:
            local_start = max(0.0, _r(local_end - PREVIEW_ZERO_LOCAL_FALLBACK_S))
        if _r(local_end - local_start) <= 0:
            continue
        win_segments.append((seg, in_idx, local_start, local_end, seg_inter_start, seg_exact_frames))

    if not win_segments:
        raise AppError("VALIDATION", "Tidak ada segmen di dalam jendela pratinjau.", status=422)

    next_idx = kept_pieces
    sec_input_by_seg: dict[int, int] = {}
    for w_idx, (seg, _in_idx, local_start, local_end, seg_inter_start, _ef) in enumerate(win_segments):
        if seg.secondary_index is not None:
            sec = spec.secondaries[seg.secondary_index]
            sec_offset = max(0.0, _r(seg_inter_start - seg.start))
            sec_ss = _r(sec.start + sec_offset)
            sec_dur_s = _fmt(local_end - local_start)
            cmd.extend(["-ss", _fmt(sec_ss), "-t", sec_dur_s, "-i", str(sec.path)])
            sec_input_by_seg[w_idx] = next_idx
            next_idx += 1

    img_loop_dur_s = _fmt(win_dur + PREVIEW_LOOP_PAD_S)
    logo_idx: int | None = None
    if spec.logo is not None:
        cmd.extend(["-loop", "1", "-t", img_loop_dur_s, "-i", str(spec.logo.path)])
        logo_idx = next_idx
        next_idx += 1

    overlay_start_idx = next_idx
    for ov in spec.png_overlays:
        cmd.extend(["-i", str(ov.path)])
        next_idx += 1

    parts: list[str] = []
    v_labels: list[str] = []
    for w_idx, (seg, in_idx, local_start, local_end, _seg_inter_start, seg_exact_frames) in enumerate(win_segments):
        piece = spec.pieces[seg.piece_index]
        sec = spec.secondaries[seg.secondary_index] if seg.secondary_index is not None else None
        parts.extend(
            _segment_video_filters(
                w_idx,
                seg,
                piece,
                local_start,
                local_end,
                sec,
                sec_input_by_seg.get(w_idx),
                spec.picture_canvas,
                piece_input_idx=in_idx,
                fast_blur=True,
                exact_frames=seg_exact_frames,
            )
        )
        v_labels.append(f"[v{w_idx}]")

    parts.append(f"{''.join(v_labels)}concat=n={len(win_segments)}:v=1:a=0[vc]")
    if has_fx and spec.video_fx is not None:
        w_start_grid = k_win_start / TARGET_FPS
        w_end_grid = k_win_end / TARGET_FPS
        m_frames = sum(ef for *_, ef in win_segments if ef is not None)
        parts.append(f"[vc]settb=1/{TARGET_FPS},setpts=N+{k_win_start}[vw]")
        parts.extend(
            video_fx_filters(
                "vw",
                "vfx",
                spec.video_fx,
                win=(w_start_grid, w_end_grid),
                total_frames=m_frames,
                canvas=spec.picture_canvas,
            )
        )
        cur_base = "vfx"
        pts_shift_s = _fmt(w_start_grid, 6)
        ov_win_start = w_start_grid
        ov_win_end = w_end_grid
    elif has_kf:
        w_start_grid = k_win_start / TARGET_FPS
        w_end_grid = k_win_end / TARGET_FPS
        parts.append(f"[vc]settb=1/{TARGET_FPS},setpts=N+{k_win_start}[vw]")
        cur_base = "vw"
        pts_shift_s = _fmt(w_start_grid, 6)
        ov_win_start = w_start_grid
        ov_win_end = w_end_grid
    else:
        w_start_s = _fmt(w_start)
        parts.append(f"[vc]setpts=PTS+{w_start_s}/TB[vw]")
        cur_base = "vw"
        pts_shift_s = w_start_s
        ov_win_start = w_start
        ov_win_end = w_end

    bd_parts, cur_base = backdrop_filters(spec, cur_base)
    parts.extend(bd_parts)
    ov_parts, cur_v = _overlay_filters(
        spec,
        cur_base,
        logo_idx,
        overlay_start_idx,
        _fmt(total_dur),
        pts_shift_s=pts_shift_s,
        win_start=ov_win_start,
        win_end=ov_win_end,
        grid_ticks=k_win_start if use_grid else None,
    )
    parts.extend(ov_parts)

    if spec.ass_path is not None:
        parts.append(
            f"[{cur_v}]ass=filename={escape_filter_path(spec.ass_path)}:"
            f"fontsdir={escape_filter_path(spec.fonts_dir)}[vo]"
        )
        v_out = "vo"
    else:
        v_out = cur_v

    if w_start <= 0:
        v_out = _add_cover(spec, cmd, parts, v_out)
    preview_w, preview_h = preview_size(spec.canvas)
    parts.append(f"[{v_out}]setpts=PTS-STARTPTS,scale={preview_w}:{preview_h}[vp]")

    cmd.extend([
        "-filter_complex", ";".join(parts),
        "-map", "[vp]", "-an",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", str(out_partial),
    ])
    return cmd


def build_render_command_v2(
    spec: RenderSpec,
    out_partial: Path,
    *,
    window: PreviewWindow | None = None,
) -> list[str]:
    """Build the complete v2 ``ffmpeg`` CLI command for ``spec`` writing to ``out_partial``."""
    offsets, segments = _validate_spec(spec)
    if window is not None:
        return _build_preview_command_v2(spec, out_partial, offsets, segments, window)
    total_dur = spec.duration
    total_dur_s = _fmt(total_dur)

    cmd: list[str] = ["ffmpeg", "-hide_banner", "-y"]
    for piece in spec.pieces:
        cmd.extend(["-ss", _fmt(piece.start), "-to", _fmt(piece.end), "-i", str(piece.path)])

    next_idx = len(spec.pieces)
    sec_input_by_seg: dict[int, int] = {}
    for seg_idx, seg in enumerate(segments):
        if seg.secondary_index is not None:
            sec = spec.secondaries[seg.secondary_index]
            seg_dur_s = _fmt(seg.end - seg.start)
            cmd.extend(["-ss", _fmt(sec.start), "-t", seg_dur_s, "-i", str(sec.path)])
            sec_input_by_seg[seg_idx] = next_idx
            next_idx += 1

    logo_idx: int | None = None
    if spec.logo is not None:
        cmd.extend(["-loop", "1", "-t", total_dur_s, "-i", str(spec.logo.path)])
        logo_idx = next_idx
        next_idx += 1

    overlay_start_idx = next_idx
    for ov in spec.png_overlays:
        cmd.extend(["-i", str(ov.path)])
        next_idx += 1

    mix = spec.audio_mix
    for sound_file in mix.files if mix is not None else ():
        cmd.extend(["-i", str(sound_file)])

    has_fx = spec.video_fx is not None
    first_in_piece, last_in_piece = _piece_join_bounds(segments)
    parts: list[str] = []
    pairs: list[str] = []
    total_frames = 0
    for seg_idx, seg in enumerate(segments):
        piece = spec.pieces[seg.piece_index]
        piece_dur = _r(piece.end - piece.start)
        local_start = max(0.0, _r(seg.start - offsets[seg.piece_index]))
        local_end = min(piece_dur, _r(seg.end - offsets[seg.piece_index]))
        sec = spec.secondaries[seg.secondary_index] if seg.secondary_index is not None else None
        seg_exact_frames = (
            max(1, frame_index(seg.end) - frame_index(seg.start))
            if has_fx or mix is not None
            else None
        )
        if seg_exact_frames is not None:
            total_frames += seg_exact_frames
        parts.extend(
            _segment_video_filters(
                seg_idx,
                seg,
                piece,
                local_start,
                local_end,
                sec,
                sec_input_by_seg.get(seg_idx),
                spec.picture_canvas,
                exact_frames=seg_exact_frames,
                pad_stop_s=EXACT_FRAME_PAD_STOP_S if mix is None else _r(local_end - local_start),
            )
        )
        parts.append(
            _segment_audio_filter(
                seg_idx,
                seg,
                piece,
                local_start,
                local_end,
                len(spec.pieces),
                first_in_piece,
                last_in_piece,
                exact_length=mix is not None,
            )
        )
        pairs.append(f"[v{seg_idx}][a{seg_idx}]")

    if mix is None:
        parts.append(f"{''.join(pairs)}concat=n={len(segments)}:v=1:a=1[vc][ac]")
    else:
        # One concat for both pads the sound of every part to whole frames: the voice would fall behind the effects.
        for kind, spec_args in (("v", "v=1:a=0[vc]"), ("a", "v=0:a=1[ac]")):
            labels = "".join(f"[{kind}{i}]" for i in range(len(segments)))
            parts.append(f"{labels}concat=n={len(segments)}:{spec_args}")
    if has_fx and spec.video_fx is not None:
        parts.extend(video_fx_filters("vc", "vfx", spec.video_fx, total_frames=total_frames, canvas=spec.picture_canvas))
        cur_base = "vfx"
    else:
        cur_base = "vc"
    bd_parts, cur_base = backdrop_filters(spec, cur_base)
    parts.extend(bd_parts)
    ov_parts, cur_v = _overlay_filters(spec, cur_base, logo_idx, overlay_start_idx, total_dur_s)
    parts.extend(ov_parts)

    if spec.ass_path is not None:
        parts.append(
            f"[{cur_v}]ass=filename={escape_filter_path(spec.ass_path)}:"
            f"fontsdir={escape_filter_path(spec.fonts_dir)}[vo]"
        )
        v_out = "vo"
    else:
        v_out = cur_v

    if mix is None:
        parts.append(f"[ac]{_voice_loudness(total_dur)}[ao]")
    else:
        parts.extend(audio_mix_filters(mix, next_idx, "ac", "ao"))

    v_out = _add_cover(spec, cmd, parts, v_out)
    cmd.extend([
        "-filter_complex", ";".join(parts),
        "-map", f"[{v_out}]", "-map", "[ao]", *FINAL_VIDEO_ARGS,
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", str(out_partial),
    ])
    return cmd


def render_clip_v2(
    spec: RenderSpec,
    out_dir: Path,
    *,
    on_progress: Callable[[float], None] | None = None,
) -> Path:
    """Build v2 command, execute ffmpeg, validate final duration/streams, and return ``final.mp4``."""
    out_dir.mkdir(parents=True, exist_ok=True)
    partial, final = out_dir / "final.partial.mp4", out_dir / "final.mp4"
    cmd = build_render_command_v2(spec, partial)
    try:
        with runnable_command(cmd, out_dir / "final.graph.txt") as runnable:
            run_ffmpeg(runnable, on_progress=on_progress)
        finalize_output(partial, final, spec.duration)
    except Exception:
        partial.unlink(missing_ok=True)
        raise
    return final
