import json
import struct
import subprocess
import zlib
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from app.core.config import BACKEND_DIR, REPO_DIR, Settings
from app.core.errors import AppError
from app.db.engine import get_engine, init_db, session_scope
from app.db.tables import Asset
from app.domain.clip_doc import Overlay
from app.domain.emoji_set import EMOJI_GROUPS, emoji_file
from app.domain.style import deep_merge, default_style
from app.pipeline.overlays import (
    DEFAULT_EMOJI_SIZE,
    EMOJI_DIR,
    EMOJI_SET_PATH,
    SPEAKER_EMOJI_DISTANCE_FACTOR,
    SPEAKER_EMOJI_SIZE,
    emoji_png,
    overlay_pngs,
    resolve_logo,
)
from app.pipeline.render_v2 import (
    LOGO_MARGIN_PX,
    LogoInput,
    PieceInput,
    PngOverlay,
    RenderSpec,
    SegmentSpec,
    render_clip_v2,
)


def _write_png(path: Path, width: int = 64, height: int = 64, rgba: tuple[int, int, int, int] = (0, 220, 255, 255)) -> Path:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    path.parent.mkdir(parents=True, exist_ok=True)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    row = b"\x00" + bytes(rgba) * width
    idat = zlib.compress(row * height)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b""))
    return path


def _extract_frame(video: Path, timestamp: float, out_png: Path) -> np.ndarray:
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-ss",
            f"{timestamp:.3f}",
            "-i",
            str(video),
            "-frames:v",
            "1",
            str(out_png),
        ],
        check=True,
        timeout=30,
    )
    return np.array(Image.open(out_png).convert("RGB"))


def test_every_emoji_in_set_has_png_file():
    assert EMOJI_SET_PATH == BACKEND_DIR / "app" / "data" / "emoji_set.json"
    assert EMOJI_DIR == BACKEND_DIR / "assets" / "emoji"

    entries = json.loads(EMOJI_SET_PATH.read_text(encoding="utf-8"))
    assert len(entries) >= 190
    by_emoji = {entry["emoji"]: entry for entry in entries}
    for required in ("😂", "🤣", "😱", "😳", "🔥", "👀", "💀", "😭", "❤️", "👍", "🤯", "🙈"):
        assert required in by_emoji

    for entry in entries:
        assert set(entry) == {"emoji", "codepoints", "file", "group"}
        assert entry["group"] in EMOJI_GROUPS
        expected_parts = [p for p in entry["codepoints"].lower().split("-") if p != "fe0f"]
        assert entry["file"] == f"{'-'.join(expected_parts)}.png"
        png_path = EMOJI_DIR / entry["file"]
        assert png_path.is_file(), f"Missing PNG file: {png_path}"
        with Image.open(png_path) as im:
            assert im.size == (512, 512), f"Expected 512x512 for {png_path}, got {im.size}"
        assert emoji_png(entry["emoji"]) == png_path


def test_emoji_file_lookup_ignores_fe0f():
    assert emoji_file("❤️") == "2764.png"
    assert emoji_file("❤") == "2764.png"
    assert emoji_file("⚡️") == "26a1.png"
    assert emoji_file("⚡") == "26a1.png"
    assert emoji_file("not-an-emoji") is None


def test_emoji_png_handles_variation_selector():
    with_fe0f = emoji_png("❤️")
    without_fe0f = emoji_png("❤")
    assert with_fe0f == without_fe0f
    assert with_fe0f == EMOJI_DIR / "2764.png"
    assert with_fe0f.is_file()

    assert emoji_png("⚡️") == emoji_png("⚡") == EMOJI_DIR / "26a1.png"


def test_unknown_emoji_is_validation_error(monkeypatch, tmp_path: Path):
    for bad in ("🦄", "🚀", "not-an-emoji", "1f602", "", "   ", None, 123):
        with pytest.raises(AppError) as exc:
            emoji_png(bad)  # type: ignore[arg-type]
        assert exc.value.code == "VALIDATION"
        assert exc.value.status == 422

    monkeypatch.setattr("app.pipeline.overlays.EMOJI_DIR", tmp_path)
    with pytest.raises(AppError) as exc_missing:
        emoji_png("🔥")
    assert exc_missing.value.code == "VALIDATION"
    assert exc_missing.value.status == 422


def test_emoji_overlay_becomes_png_overlay_with_size_and_window():
    overlays = [
        Overlay(id="lbl", type="label", start=0.0, end=2.0, x=0.5, y=0.2, text="halo"),
        Overlay(id="arr", type="arrow", start=0.0, end=2.0, x=0.3, y=0.3, rotation=45.0),
        Overlay(id="em1", type="emoji", start=1.25, end=3.5, x=0.25, y=0.4, rotation=-15.0, emoji="🔥"),
        Overlay(
            id="em2",
            type="emoji",
            start=4.0,
            end=6.0,
            x=0.75,
            y=0.6,
            rotation=12.5,
            emoji="❤️",
            style={"size": 220},
        ),
    ]
    res = overlay_pngs(overlays, [], default_style())
    assert res == [
        PngOverlay(
            path=EMOJI_DIR / "1f525.png",
            x=0.25,
            y=0.4,
            size=DEFAULT_EMOJI_SIZE,
            start=1.25,
            end=3.5,
            rotation=-15.0,
        ),
        PngOverlay(
            path=EMOJI_DIR / "2764.png",
            x=0.75,
            y=0.6,
            size=220,
            start=4.0,
            end=6.0,
            rotation=12.5,
        ),
    ]

    for bad_size in (0, -32, True, False, 120.5, "160"):
        bad_ov = Overlay(id="bad_s", type="emoji", start=0.0, end=1.0, x=0.5, y=0.5, emoji="🔥", style={"size": bad_size})
        with pytest.raises(AppError) as exc:
            overlay_pngs([bad_ov], [], default_style())
        assert exc.value.code == "VALIDATION"
        assert exc.value.status == 422

    for bad_window in ((2.0, 2.0), (3.0, 1.0)):
        bad_ov = Overlay(
            id="bad_w",
            type="emoji",
            start=bad_window[0],
            end=bad_window[1],
            x=0.5,
            y=0.5,
            emoji="🔥",
        )
        with pytest.raises(AppError) as exc_w:
            overlay_pngs([bad_ov], [], default_style())
        assert exc_w.value.code == "VALIDATION"
        assert exc_w.value.status == 422

    empty_emoji = Overlay(id="bad_e", type="emoji", start=0.0, end=1.0, x=0.5, y=0.5, emoji=None)
    with pytest.raises(AppError) as exc_e:
        overlay_pngs([empty_emoji], [], default_style())
    assert exc_e.value.code == "VALIDATION"
    assert exc_e.value.status == 422


def test_speaker_emoji_sits_above_subtitle_line_only_when_style_enabled():
    lines = [
        {"id": 1, "start": 0.5, "end": 2.0, "text": "lucu banget", "speaker_emoji": "😂"},
        {"id": 2, "start": 2.1, "end": 3.0, "text": "tanpa emoji", "speaker_emoji": None},
        {"id": 3, "start": 3.1, "end": 4.0, "text": "kosong", "speaker_emoji": ""},
        {"id": 4, "start": 5.0, "end": 5.0, "text": "nol durasi", "speaker_emoji": "🔥"},
        {"id": 5, "start": 5.2, "end": 6.5, "text": "kaget", "speaker_emoji": "😱"},
    ]

    # Disabled by default -> no speaker_emoji PngOverlay emitted (even if lines contain unknown emoji).
    disabled_style = default_style()
    assert overlay_pngs([], lines + [{"id": 6, "start": 7.0, "end": 8.0, "text": "x", "speaker_emoji": "🦄"}], disabled_style) == []

    # Subtitle disabled -> also emits no speaker_emoji.
    sub_off = deep_merge(default_style(), {"subtitle": {"enabled": False, "speaker_emoji": True}})
    assert overlay_pngs([], lines, sub_off) == []

    # Enabled with bottom anchor (default offset_y=420, size=104):
    # sub_top = 1920 - 420 - 104 = 1396; center_y = 1396 - 1.2 * 96 = 1280.8.
    enabled_bottom = deep_merge(default_style(), {"subtitle": {"speaker_emoji": True}})
    res_bottom = overlay_pngs([], lines, enabled_bottom)
    assert len(res_bottom) == 2
    expected_bottom_y = (1920 - 420 - 104 - SPEAKER_EMOJI_DISTANCE_FACTOR * SPEAKER_EMOJI_SIZE) / 1920
    assert res_bottom[0] == PngOverlay(
        path=EMOJI_DIR / "1f602.png",
        x=0.5,
        y=pytest.approx(expected_bottom_y),
        size=SPEAKER_EMOJI_SIZE,
        start=0.5,
        end=2.0,
        rotation=0.0,
    )
    assert res_bottom[1] == PngOverlay(
        path=EMOJI_DIR / "1f631.png",
        x=0.5,
        y=pytest.approx(expected_bottom_y),
        size=SPEAKER_EMOJI_SIZE,
        start=5.2,
        end=6.5,
        rotation=0.0,
    )

    # Middle anchor: offset_y=40, size=100 -> sub_top = 960 + 40 - 50 = 950 -> center_y = 834.8.
    enabled_mid = deep_merge(
        default_style(),
        {"subtitle": {"speaker_emoji": True, "size": 100, "position": {"anchor": "middle", "offset_y": 40}}},
    )
    res_mid = overlay_pngs([], [lines[0]], enabled_mid)
    assert res_mid[0].y == pytest.approx((960 + 40 - 50 - 1.2 * 96) / 1920)

    # Top anchor: offset_y=260, size=96 -> sub_top = 260 -> center_y = 144.8.
    enabled_top = deep_merge(
        default_style(),
        {"subtitle": {"speaker_emoji": True, "size": 96, "position": {"anchor": "top", "offset_y": 260}}},
    )
    res_top = overlay_pngs([], [lines[0]], enabled_top)
    assert res_top[0].y == pytest.approx((260 - 1.2 * 96) / 1920)

    # Clamping near top edge (48 px) and bottom edge (1872 px).
    clamp_top = deep_merge(
        default_style(),
        {"subtitle": {"speaker_emoji": True, "size": 96, "position": {"anchor": "top", "offset_y": 40}}},
    )
    assert overlay_pngs([], [lines[0]], clamp_top)[0].y == pytest.approx(48.0 / 1920)

    clamp_bot = deep_merge(
        default_style(),
        {"subtitle": {"speaker_emoji": True, "size": 40, "position": {"anchor": "bottom", "offset_y": -150}}},
    )
    assert overlay_pngs([], [lines[0]], clamp_bot)[0].y == pytest.approx(1872.0 / 1920)

    # Unknown speaker_emoji when enabled raises VALIDATION.
    bad_lines = [{"id": 1, "start": 0.5, "end": 1.5, "text": "x", "speaker_emoji": "🦄"}]
    with pytest.raises(AppError) as exc_bad:
        overlay_pngs([], bad_lines, enabled_bottom)
    assert exc_bad.value.code == "VALIDATION"
    assert exc_bad.value.status == 422


def test_resolve_logo_none_when_disabled(tmp_path: Path):
    settings = Settings(data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)

    assert resolve_logo(engine, default_style(), settings) is None

    disabled_style = deep_merge(
        default_style(),
        {"logo": {"enabled": False, "asset_id": "nonexistent", "anchor": "top-right", "size": 120, "opacity": 0.8}},
    )
    assert resolve_logo(engine, disabled_style, settings) is None


def test_resolve_logo_missing_asset_is_validation_error(tmp_path: Path):
    settings = Settings(data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)

    style_missing_row = deep_merge(
        default_style(),
        {"logo": {"enabled": True, "asset_id": "missing-id", "anchor": "top-left", "size": 100, "opacity": 1.0}},
    )
    with pytest.raises(AppError) as exc_row:
        resolve_logo(engine, style_missing_row, settings)
    assert exc_row.value.code == "VALIDATION"
    assert exc_row.value.status == 422
    assert "Logo tidak ditemukan" in exc_row.value.message

    with session_scope(engine) as session:
        session.add(Asset(id="dangling", type="logo", path="assets/dangling.png"))

    style_missing_file = deep_merge(
        default_style(),
        {"logo": {"enabled": True, "asset_id": "dangling", "anchor": "top-left", "size": 100, "opacity": 1.0}},
    )
    with pytest.raises(AppError) as exc_file:
        resolve_logo(engine, style_missing_file, settings)
    assert exc_file.value.code == "VALIDATION"
    assert exc_file.value.status == 422
    assert "Logo tidak ditemukan" in exc_file.value.message

    with pytest.raises(AppError) as exc_minimal:
        resolve_logo(engine, {"logo": {"enabled": True, "asset_id": "missing-id"}}, settings)
    assert exc_minimal.value.code == "VALIDATION"
    assert exc_minimal.value.status == 422
    assert "Logo tidak ditemukan" in exc_minimal.value.message


def test_resolve_logo_returns_logo_input_with_engine_and_session(tmp_path: Path):
    settings = Settings(data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)

    rel_logo = _write_png(tmp_path / "assets" / "brand.png", 64, 64, (10, 200, 250, 255))
    abs_logo = _write_png(tmp_path / "external" / "abs_logo.png", 64, 64, (250, 10, 100, 255))

    with session_scope(engine) as session:
        session.add(Asset(id="logo-rel", type="logo", path="assets/brand.png"))
        session.add(Asset(id="logo-abs", type="logo", path=str(abs_logo)))

    style_rel = deep_merge(
        default_style(),
        {"logo": {"enabled": True, "asset_id": "logo-rel", "anchor": "top-right", "size": 140, "opacity": 0.85}},
    )
    got_engine = resolve_logo(engine, style_rel, settings)
    assert got_engine == LogoInput(path=rel_logo, anchor="top-right", size=140, opacity=0.85)

    style_abs = deep_merge(
        default_style(),
        {"logo": {"enabled": True, "asset_id": "logo-abs", "anchor": "bottom-left", "size": 96, "opacity": 1.0}},
    )
    with session_scope(engine) as session:
        got_session = resolve_logo(session, style_abs, settings)
    assert got_session == LogoInput(path=abs_logo, anchor="bottom-left", size=96, opacity=1.0)


def test_notices_credit_twemoji_cc_by():
    notices = (REPO_DIR / "docs" / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert "## Emoji" in notices
    assert "Twemoji" in notices
    assert "https://github.com/jdecked/twemoji" in notices
    assert "backend/assets/emoji/" in notices
    assert "CC-BY-4.0" in notices
    assert "backend/assets/TWEMOJI-LICENSE.txt" in notices
    assert (BACKEND_DIR / "assets" / "TWEMOJI-LICENSE.txt").is_file()


@pytest.mark.slow
def test_emoji_and_logo_overlay_real_ffmpeg(synthetic_video: Path, tmp_path: Path):
    settings = Settings(data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)

    # Bright cyan square logo stored under DATA_DIR/assets/
    _write_png(tmp_path / "assets" / "cyan_logo.png", 64, 64, (0, 220, 255, 255))
    with session_scope(engine) as session:
        session.add(Asset(id="cyan-logo", type="logo", path="assets/cyan_logo.png"))

    logo_size = 120
    style = deep_merge(
        default_style(),
        {
            "subtitle": {"speaker_emoji": True, "size": 104, "position": {"anchor": "bottom", "offset_y": 200}},
            "logo": {
                "enabled": True,
                "asset_id": "cyan-logo",
                "anchor": "top-right",
                "size": logo_size,
                "opacity": 1.0,
            },
        },
    )

    logo_input = resolve_logo(engine, style, settings)
    assert logo_input is not None

    overlays = [
        Overlay(id="em1", type="emoji", start=0.5, end=2.5, x=0.5, y=0.20, emoji="🔥", style={"size": 160}),
    ]
    lines = [
        {"id": 1, "start": 0.5, "end": 2.5, "text": "wow", "speaker_emoji": "❤️"},
    ]
    png_overlays = overlay_pngs(overlays, lines, style)
    assert len(png_overlays) == 2

    # fit_solid with y=0.0, color=#000000 leaves top [0..655] and bottom [1265..1919] pure black on 1280x720 source.
    spec = RenderSpec(
        pieces=[PieceInput(synthetic_video, 0.0, 4.0, 1280, 720, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "fit_solid", {"y": 0.0, "scale": 1.0, "color": "#000000"})],
        png_overlays=png_overlays,
        logo=logo_input,
    )
    out_dir = tmp_path / "render_out"
    final = render_clip_v2(spec, out_dir)
    assert final.is_file()

    active_frame = _extract_frame(final, 1.5, tmp_path / "frame_active.png")
    after_frame = _extract_frame(final, 3.5, tmp_path / "frame_after.png")
    assert active_frame.shape == (1920, 1080, 3)

    # 1. Logo at top-right: x in [1080 - 48 - 120, 1080 - 48] = [912, 1032], y in [48, 168].
    logo_cx = 1080 - LOGO_MARGIN_PX - logo_size // 2
    logo_cy = LOGO_MARGIN_PX + logo_size // 2
    for frame in (active_frame, after_frame):
        logo_patch = frame[logo_cy - 20 : logo_cy + 20, logo_cx - 20 : logo_cx + 20]
        assert logo_patch[:, :, 0].mean() < 40
        assert logo_patch[:, :, 1].mean() > 180
        assert logo_patch[:, :, 2].mean() > 200

    # 2. Explicit 🔥 emoji centered at (0.5*1080, 0.20*1920) = (540, 384) during [0.5, 2.5].
    em_cx, em_cy = round(0.5 * 1080), round(0.20 * 1920)
    em_patch = active_frame[em_cy - 40 : em_cy + 40, em_cx - 40 : em_cx + 40]
    assert int(((em_patch[:, :, 0] > 180) & (em_patch[:, :, 1] > 80)).sum()) > 500
    assert active_frame[em_cy - 40 : em_cy + 40, 100:180].max() < 25  # neighboring top band stays black
    assert after_frame[em_cy - 40 : em_cy + 40, em_cx - 40 : em_cx + 40].max() < 25

    # 3. Speaker ❤️ emoji centered at (540, round((1920 - 200 - 104 - 1.2*96))) = (540, 1501) during [0.5, 2.5].
    sp_cx = 540
    sp_cy = round(png_overlays[1].y * 1920)
    assert sp_cy == 1501
    sp_patch = active_frame[sp_cy - 30 : sp_cy + 30, sp_cx - 30 : sp_cx + 30]
    assert int(((sp_patch[:, :, 0] > 170) & (sp_patch[:, :, 1] < 90)).sum()) > 400
    assert active_frame[sp_cy - 30 : sp_cy + 30, 100:180].max() < 25  # neighboring bottom band stays black
    assert after_frame[sp_cy - 30 : sp_cy + 30, sp_cx - 30 : sp_cx + 30].max() < 25


def test_sticker_overlay_emoji_and_asset_ordering(tmp_path: Path):
    settings = Settings(data_dir=str(tmp_path / "data"))
    engine = get_engine(settings)
    init_db(engine)
    img_path = _write_png(Path(settings.data_dir) / "assets" / "stk1.png", width=400, height=200)
    with session_scope(engine) as session:
        session.add(
            Asset(
                id="stk1",
                type="image",
                path="assets/stk1.png",
                width=400,
                height=200,
                name="foto.png",
            )
        )
        session.commit()

    overlays = [
        Overlay(
            id="s_late",
            type="sticker",
            start=2.0,
            end=5.0,
            x=0.4,
            y=0.4,
            rotation=15.0,
            source={"kind": "asset", "asset_id": "stk1", "aspect": 2.0},
            style={"size": 300, "opacity": 0.7, "animation": {"in": "pop", "out": "fade"}},
        ),
        Overlay(id="em_old", type="emoji", start=3.0, end=6.0, x=0.2, y=0.2, emoji="🔥"),
        Overlay(
            id="s_early",
            type="sticker",
            start=0.5,
            end=4.0,
            x=0.6,
            y=0.6,
            rotation=-10.0,
            source={"kind": "emoji", "emoji": "😂"},
            style={"size": 180, "opacity": 1.0, "animation": None},
        ),
    ]
    sp_lines = [{"id": 1, "start": 0.0, "end": 3.0, "text": "hai", "speaker_emoji": "❤️"}]
    res = overlay_pngs(
        overlays,
        sp_lines,
        deep_merge(default_style(), {"subtitle": {"speaker_emoji": True}}),
        session_or_engine=engine,
        settings=settings,
    )
    assert len(res) == 4
    # Legacy emoji comes first, then new stickers sorted by start ascending, then speaker emoji on top
    assert res[0].legacy is True
    assert res[0].path == EMOJI_DIR / "1f525.png"
    assert res[1] == PngOverlay(
        path=EMOJI_DIR / "1f602.png",
        x=0.6,
        y=0.6,
        size=180,
        height=180,
        start=0.5,
        end=4.0,
        rotation=-10.0,
        opacity=1.0,
        in_type="none",
        out_type="none",
        legacy=False,
    )
    assert res[2] == PngOverlay(
        path=img_path,
        x=0.4,
        y=0.4,
        size=300,
        height=150,
        start=2.0,
        end=5.0,
        rotation=15.0,
        opacity=0.7,
        in_type="pop",
        out_type="fade",
        legacy=False,
    )
    assert res[3].legacy is True
    assert res[3].path == EMOJI_DIR / "2764.png"
