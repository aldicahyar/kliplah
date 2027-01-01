import json
import re
import subprocess
from pathlib import Path

import pytest

from app.core.errors import AppError
from app.core.models import ReframeSegment
from app.domain.canvas import CANVASES
from app.domain.layouts import FACECAM_LAYOUTS
from app.pipeline.layout_filters import OUT_H, OUT_W, SegmentGeometry, layout_filter
from app.pipeline.render import _layout

BOX_78 = {"x": 0.78, "y": 0.7, "w": 0.2, "h": 0.28}


def _strip_outer_pads(chain: str, in_pad: str, out_pad: str) -> str:
    prefix, suffix = f"[{in_pad}]", f"[{out_pad}]"
    assert chain.startswith(prefix), chain
    assert chain.endswith(suffix), chain
    return chain[len(prefix):-len(suffix)]


def test_default_layouts_filters_match_m1():
    fc_geo = SegmentGeometry("face_crop", {"x": 0.3, "zoom": 1.0}, 1920, 1080)
    fc_chain = layout_filter(fc_geo, "in0", "out0", uid="0")
    fc_body = _strip_outer_pads(fc_chain, "in0", "out0")
    assert fc_body == _layout(0, ReframeSegment(start=0, end=5, mode="track", x=0.3), 1920, 1080)
    assert fc_chain == "[in0]crop=608:1080:272:0,scale=1080:1920[out0]"

    # 1280x720 golden check
    fc_720 = layout_filter(SegmentGeometry("face_crop", {"x": 0.3}, 1280, 720), "in0", "out0", uid="0")
    assert fc_720 == "[in0]crop=404:720:182:0,scale=1080:1920[out0]"

    fb_geo = SegmentGeometry("fit_blur", {}, 1920, 1080)
    fb_chain = layout_filter(fb_geo, "in2", "out2", uid="2")
    fb_body = _strip_outer_pads(fb_chain, "in2", "out2")
    assert fb_body == _layout(2, ReframeSegment(start=0, end=5, mode="wide", x=0.5), 1920, 1080)
    assert fb_chain == (
        "[in2]split[bg2][fg2];"
        "[bg2]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bgb2];"
        "[fg2]scale=1080:-2[fgs2];"
        "[bgb2][fgs2]overlay=(W-w)/2:(H-h)/2[out2]"
    )


def test_face_crop_zoom_shrinks_crop_window():
    geo_1080 = SegmentGeometry("face_crop", {"x": 0.5, "zoom": 2.0}, 1920, 1080)
    assert layout_filter(geo_1080, "v0", "v1") == "[v0]crop=304:540:808:270,scale=1080:1920[v1]"

    geo_720 = SegmentGeometry("face_crop", {"x": 0.2, "zoom": 1.5}, 1280, 720)
    # cw = even(720 * 9/16 / 1.5) = 270, ch = even(720 / 1.5) = 480
    # cx = round(0.2 * 1280 - 135) = 256 - 135 = 121, cy = (720 - 480) // 2 = 120
    assert layout_filter(geo_720, "v0", "v1") == "[v0]crop=270:480:121:120,scale=1080:1920[v1]"

    # gameplay_full uses the same 9:16 crop geometry when facecam_box is set
    gp_geo = SegmentGeometry("gameplay_full", {"x": 0.5, "zoom": 2.0}, 1920, 1080, facecam_box=BOX_78)
    assert layout_filter(gp_geo, "v0", "v1") == "[v0]crop=304:540:808:270,scale=1080:1920[v1]"


def test_portrait_source_face_crop_falls_back_to_fit_blur():
    geo = SegmentGeometry("face_crop", {"x": 0.3, "zoom": 1.0}, 1080, 2400)
    out = layout_filter(geo, "in0", "out0", uid="4")
    assert out == (
        "[in0]split[bg4][fg4];"
        "[bg4]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bgb4];"
        "[fg4]scale=1080:-2[fgs4];"
        "[bgb4][fgs4]overlay=(W-w)/2:(H-h)/2[out0]"
    )


def test_odd_landscape_height_face_crop_does_not_fall_back_to_fit_blur():
    geo_1083 = SegmentGeometry("face_crop", {"x": 0.5, "zoom": 1.0}, 1919, 1083)
    out_1083 = layout_filter(geo_1083, "in0", "out0", uid="0")
    assert "boxblur" not in out_1083
    # cw = even(1083 * 9/16) = even(609.1875) = 610, ch = min(even(1083), 1082) = 1082
    # cx = round(0.5 * 1919 - 305) = 654, cy = round((1083 - 1082) / 2) = 0
    assert out_1083 == "[in0]crop=610:1082:654:0,scale=1080:1920[out0]"

    geo_719 = SegmentGeometry("face_crop", {"x": 0.25, "zoom": 1.0}, 1280, 719)
    out_719 = layout_filter(geo_719, "in0", "out0", uid="0")
    assert "boxblur" not in out_719
    # cw = even(719 * 9/16) = even(404.4375) = 404, ch = min(even(719), 718) = 718
    # cx = round(0.25 * 1280 - 202) = 118, cy = round((719 - 718) / 2) = 0
    assert out_719 == "[in0]crop=404:718:118:0,scale=1080:1920[out0]"


def test_fit_blur_y_and_scale_move_foreground():
    geo_down = SegmentGeometry("fit_blur", {"y": 0.2, "scale": 0.8}, 1920, 1080)
    assert layout_filter(geo_down, "in0", "out0", uid="1") == (
        "[in0]split[bg1][fg1];"
        "[bg1]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bgb1];"
        "[fg1]scale=864:-2[fgs1];"
        "[bgb1][fgs1]overlay=(W-w)/2:(H-h)/2+384[out0]"
    )

    geo_up = SegmentGeometry("fit_blur", {"y": -0.25, "scale": 1.25}, 1280, 720)
    out_up = layout_filter(geo_up, "in0", "out0", uid="1")
    assert "[fg1]scale=1350:-2[fgs1]" in out_up
    assert "overlay=(W-w)/2:(H-h)/2-480[out0]" in out_up


def test_fit_solid_uses_param_color_then_background_color():
    geo_param = SegmentGeometry(
        "fit_solid",
        {"y": 0.0, "scale": 1.0, "color": "#112233"},
        1920,
        1080,
        background={"type": "solid", "color": "#AABBCC"},
    )
    out_param = layout_filter(geo_param, "in0", "out0", uid="5")
    assert "color=c=#112233:s=1080x1920" in out_param
    assert "#AABBCC" not in out_param
    assert ":shortest=1" in out_param

    geo_bg = SegmentGeometry(
        "fit_solid",
        {"y": 0.0, "scale": 1.0, "color": None},
        1920,
        1080,
        background={"type": "solid", "color": "#AABBCC"},
    )
    out_bg = layout_filter(geo_bg, "in0", "out0", uid="6")
    assert "color=c=#AABBCC:s=1080x1920" in out_bg
    assert ":shortest=1" in out_bg


def test_fit_solid_default_leaves_bottom_area_free():
    geo = SegmentGeometry("fit_solid", {}, 1280, 720, background={"type": "solid", "color": "#090909"})
    out = layout_filter(geo, "in0", "out0", uid="0")
    assert "color=c=#090909:s=1080x1920" in out
    assert "scale=1080:-2" in out
    assert "overlay=(W-w)/2:(H-h)/2-288:shortest=1[out0]" in out

    # For 16:9 scaled to width 1080 -> height 608; top = (1920 - 608)/2 - 288 = 368; bottom = 976 < 1920 - 600
    fg_h = int(round(720 * 1080 / 1280 / 2) * 2)
    fg_y = (OUT_H - fg_h) / 2 + (-0.15 * OUT_H)
    assert fg_y + fg_h < OUT_H - 600


def test_facecam_gameplay_geometry():
    geo = SegmentGeometry("facecam_gameplay", {"split": 0.34, "game_x": 0.5}, 1920, 1080, facecam_box=BOX_78)
    out = layout_filter(geo, "in0", "out0", uid="7")
    assert out == (
        "[in0]split[top7][bot7];"
        "[top7]crop=384:302:1498:756,scale=1080:652:force_original_aspect_ratio=increase,crop=1080:652,setsar=1[tops7];"
        "[bot7]crop=920:1080:500:0,scale=1080:1268,setsar=1[bots7];"
        "[tops7][bots7]vstack[out0]"
    )

    geo_720 = SegmentGeometry("facecam_gameplay", {"split": 0.34, "game_x": 0.5}, 1280, 720, facecam_box=BOX_78)
    out_720 = layout_filter(geo_720, "in0", "out0", uid="8")
    assert "[top8]crop=256:202:998:504,scale=1080:652:force_original_aspect_ratio=increase,crop=1080:652,setsar=1[tops8]" in out_720
    assert "[bot8]crop=614:720:333:0,scale=1080:1268,setsar=1[bots8]" in out_720
    assert "[tops8][bots8]vstack[out0]" in out_720


def test_facecam_gameplay_game_crop_clamped_at_edges():
    geo_left = SegmentGeometry("facecam_gameplay", {"split": 0.34, "game_x": 0.0}, 1920, 1080, facecam_box=BOX_78)
    assert "crop=920:1080:0:0,scale=1080:1268" in layout_filter(geo_left, "in0", "out0")

    geo_right = SegmentGeometry("facecam_gameplay", {"split": 0.34, "game_x": 1.0}, 1920, 1080, facecam_box=BOX_78)
    assert "crop=920:1080:1000:0,scale=1080:1268" in layout_filter(geo_right, "in0", "out0")


def test_facecam_full_crops_box_then_fits_on_blur():
    geo = SegmentGeometry("facecam_full", {}, 1280, 720, facecam_box=BOX_78)
    out = layout_filter(geo, "in0", "out0", uid="9")
    assert out == (
        "[in0]crop=256:202:998:504,split[bg9][fg9];"
        "[bg9]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2,setsar=1[bgb9];"
        "[fg9]scale=1080:-2,setsar=1[fgs9];"
        "[bgb9][fgs9]overlay=(W-w)/2:(H-h)/2[out0]"
    )


def test_stack_two_sources_with_independent_crops():
    geo = SegmentGeometry(
        "stack",
        {
            "top": {"x": 0.2, "zoom": 1.5},
            "bottom": {"x": 0.8, "zoom": 1.2},
            "split": 0.45,
            "secondary": {"project_id": "p2", "start": 10.0},
        },
        1920,
        1080,
    )
    out = layout_filter(geo, "main0", "out0", secondary_label="sec0", secondary_size=(1280, 720), uid="3")
    # top_h = even(round(0.45 * 1920)) = 864, bot_h = 1056
    # top (1920x1080): base_w = 1080*1080/864 = 1350; /1.5 -> cw=900, ch=720, cx=clamp(384-450,0,1020)=0, cy=180
    # bot (1280x720): base_w = 720*1080/1056 = 736.36; /1.2 = 613.63 -> cw=614, ch=600, cx=clamp(1024-307,0,666)=666, cy=60
    assert out == (
        "[main0]crop=900:720:0:180,scale=1080:864,setsar=1[top3];"
        "[sec0]crop=614:600:666:60,scale=1080:1056,setsar=1[bot3];"
        "[top3][bot3]vstack[out0]"
    )

    # Also works when caller omits metadata-only `secondary` dict in SegmentGeometry.params
    geo_no_meta = SegmentGeometry("stack", {"top": {"x": 0.5, "zoom": 1.0}, "bottom": {"x": 0.5, "zoom": 1.0}, "split": 0.5}, 1280, 720)
    out_no_meta = layout_filter(geo_no_meta, "main0", "out0", secondary_label="sec0", secondary_size=(1280, 720), uid="4")
    assert "[top4][bot4]vstack[out0]" in out_no_meta


def test_facecam_layout_without_box_raises_validation():
    for layout in sorted(FACECAM_LAYOUTS):
        geo = SegmentGeometry(layout, {}, 1920, 1080, facecam_box=None)
        with pytest.raises(AppError) as exc:
            layout_filter(geo, "in0", "out0")
        assert exc.value.code == "VALIDATION"

    # stack without secondary_label or secondary_size also raises VALIDATION
    stack_geo = SegmentGeometry("stack", {}, 1920, 1080)
    with pytest.raises(AppError) as exc1:
        layout_filter(stack_geo, "in0", "out0", secondary_label=None, secondary_size=(1280, 720))
    assert exc1.value.code == "VALIDATION"
    with pytest.raises(AppError) as exc2:
        layout_filter(stack_geo, "in0", "out0", secondary_label="sec0", secondary_size=None)
    assert exc2.value.code == "VALIDATION"

    # unknown layout / out-of-range params raise VALIDATION
    with pytest.raises(AppError) as exc3:
        layout_filter(SegmentGeometry("diagonal", {}, 1920, 1080), "in0", "out0")
    assert exc3.value.code == "VALIDATION"


def test_all_even_dimensions():
    combos = [
        ("face_crop", {"x": 0.0, "zoom": 1.0}, (1920, 1080), None, None),
        ("face_crop", {"x": 0.33, "zoom": 1.37}, (1920, 1080), None, None),
        ("face_crop", {"x": 1.0, "zoom": 2.75}, (1280, 720), None, None),
        ("face_crop", {"x": 0.5, "zoom": 1.0}, (1080, 1920), None, None),
        ("face_crop", {"x": 0.5, "zoom": 1.0}, (1919, 1083), None, None),
        ("face_crop", {"x": 0.25, "zoom": 1.0}, (1280, 719), None, None),
        ("fit_blur", {"y": -0.33, "scale": 0.555}, (1920, 1080), None, None),
        ("fit_blur", {"y": 0.41, "scale": 1.333}, (1280, 720), None, None),
        ("fit_solid", {"y": -0.15, "scale": 0.777, "color": "#123456"}, (1920, 1080), None, None),
        ("fit_solid", {"y": 0.25, "scale": 1.111}, (1280, 720), None, None),
        ("facecam_gameplay", {"split": 0.17, "game_x": 0.13}, (1920, 1080), {"x": 0.01, "y": 0.01, "w": 0.17, "h": 0.23}, None),
        ("facecam_gameplay", {"split": 0.34, "game_x": 0.99}, (1280, 720), {"x": 0.78, "y": 0.7, "w": 0.22, "h": 0.3}, None),
        ("facecam_gameplay", {"split": 0.69, "game_x": 0.5}, (1920, 1080), {"x": 0.75, "y": 0.0, "w": 0.25, "h": 0.25}, None),
        ("facecam_gameplay", {"split": 0.45, "game_x": 0.5}, (1080, 1920), {"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.2}, None),
        ("gameplay_full", {"x": 0.15, "zoom": 1.43}, (1920, 1080), BOX_78, None),
        ("gameplay_full", {"x": 0.88, "zoom": 2.11}, (1280, 720), BOX_78, None),
        ("facecam_full", {}, (1920, 1080), {"x": 0.02, "y": 0.73, "w": 0.19, "h": 0.25}, None),
        ("facecam_full", {}, (1280, 720), {"x": 0.77, "y": 0.71, "w": 0.23, "h": 0.29}, None),
        ("stack", {"top": {"x": 0.11, "zoom": 1.13}, "bottom": {"x": 0.89, "zoom": 1.77}, "split": 0.23}, (1920, 1080), None, (1280, 720)),
        ("stack", {"top": {"x": 0.5, "zoom": 2.33}, "bottom": {"x": 0.3, "zoom": 1.0}, "split": 0.51}, (1280, 720), None, (1920, 1080)),
        ("stack", {"top": {"x": 0.7, "zoom": 1.0}, "bottom": {"x": 0.2, "zoom": 1.5}, "split": 0.79}, (1920, 1080), None, (1080, 1920)),
        ("stack", {"top": {"x": 0.4, "zoom": 1.25}, "bottom": {"x": 0.6, "zoom": 1.9}, "split": 0.37}, (1080, 1920), None, (1280, 720)),
    ]
    assert len(combos) >= 20
    for idx, (layout, params, (sw, sh), box, sec_size) in enumerate(combos):
        geo = SegmentGeometry(layout, params, sw, sh, facecam_box=box)
        sec_label = "sec0" if layout == "stack" else None
        fc = layout_filter(geo, "in0", "out0", secondary_label=sec_label, secondary_size=sec_size, uid=str(idx))

        crops = re.findall(r"crop=(\d+):(\d+):(-?\d+):(-?\d+)", fc)
        for crop_idx, (w_s, h_s, x_s, y_s) in enumerate(crops):
            w, h, x, y = int(w_s), int(h_s), int(x_s), int(y_s)
            bound_w, bound_h = sec_size if (layout == "stack" and crop_idx == 1) else (sw, sh)
            assert w >= 2 and w % 2 == 0, (layout, params, fc)
            assert h >= 2 and h % 2 == 0, (layout, params, fc)
            assert x >= 0 and y >= 0, (layout, params, fc)
            assert x + w <= bound_w and y + h <= bound_h, (layout, params, fc)

        for w_s, h_s in re.findall(r"scale=(\d+):(-?\d+)", fc):
            w, h = int(w_s), int(h_s)
            assert w >= 2 and w % 2 == 0, (layout, params, fc)
            assert h == -2 or (h >= 2 and h % 2 == 0), (layout, params, fc)

        for w_s, h_s in re.findall(r"color=[^,]+:s=(\d+)x(\d+)", fc):
            w, h = int(w_s), int(h_s)
            assert w >= 2 and w % 2 == 0 and h >= 2 and h % 2 == 0, (layout, params, fc)


@pytest.mark.slow
def test_layouts_render_to_1080x1920_real_ffmpeg(synthetic_video: Path, tmp_path: Path):
    cases = [
        ("face_crop", {"x": 0.3, "zoom": 1.5}, None),
        ("fit_blur", {"y": -0.1, "scale": 0.9}, None),
        ("fit_solid", {"y": -0.15, "scale": 1.0, "color": "#112233"}, None),
        ("facecam_gameplay", {"split": 0.34, "game_x": 0.4}, BOX_78),
        ("gameplay_full", {"x": 0.6, "zoom": 1.2}, BOX_78),
        ("facecam_full", {}, BOX_78),
        ("stack", {"top": {"x": 0.2, "zoom": 1.3}, "bottom": {"x": 0.8, "zoom": 1.1}, "split": 0.45}, None),
    ]
    for layout, params, box in cases:
        out_mp4 = tmp_path / f"{layout}.mp4"
        geo = SegmentGeometry(layout, params, 1280, 720, facecam_box=box)
        if layout == "stack":
            fc = layout_filter(geo, "0:v", "vout", secondary_label="1:v", secondary_size=(1280, 720), uid="0")
            cmd = [
                "ffmpeg", "-v", "error", "-y",
                "-ss", "0", "-t", "0.3", "-i", str(synthetic_video),
                "-ss", "5", "-t", "0.3", "-i", str(synthetic_video),
                "-filter_complex", fc, "-map", "[vout]", "-frames:v", "1",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(out_mp4),
            ]
        else:
            fc = layout_filter(geo, "0:v", "vout", uid="0")
            # Run fit_solid without -frames:v 1 so :shortest=1 termination on infinite color= is verified
            frame_cap = [] if layout == "fit_solid" else ["-frames:v", "1"]
            cmd = [
                "ffmpeg", "-v", "error", "-y",
                "-ss", "0", "-t", "0.3", "-i", str(synthetic_video),
                "-filter_complex", fc, "-map", "[vout]", *frame_cap,
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(out_mp4),
            ]
        subprocess.run(cmd, check=True, timeout=30)
        probe = json.loads(subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "json", str(out_mp4)],
            capture_output=True, text=True, check=True,
        ).stdout)
        stream = probe["streams"][0]
        assert (stream["width"], stream["height"]) == (OUT_W, OUT_H), layout

    # Also verify non-square SAR input on multi-stream branches (facecam_gameplay, facecam_full, stack)
    for layout, box in [("facecam_gameplay", BOX_78), ("facecam_full", BOX_78), ("stack", None)]:
        out_mp4 = tmp_path / f"{layout}_sar.mp4"
        geo = SegmentGeometry(layout, {}, 1280, 720, facecam_box=box)
        if layout == "stack":
            fc = f"[0:v]setsar=4/3[s0];[1:v]setsar=16/15[s1];" + layout_filter(
                geo, "s0", "vout", secondary_label="s1", secondary_size=(1280, 720), uid="1"
            )
            inputs = ["-ss", "0", "-t", "0.2", "-i", str(synthetic_video), "-ss", "5", "-t", "0.2", "-i", str(synthetic_video)]
        else:
            fc = "[0:v]setsar=4/3[s0];" + layout_filter(geo, "s0", "vout", uid="1")
            inputs = ["-ss", "0", "-t", "0.2", "-i", str(synthetic_video)]
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", fc, "-map", "[vout]",
             "-frames:v", "1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(out_mp4)],
            check=True, timeout=30,
        )
        probe = json.loads(subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "json", str(out_mp4)],
            capture_output=True, text=True, check=True,
        ).stdout)
        stream = probe["streams"][0]
        assert (stream["width"], stream["height"]) == (OUT_W, OUT_H), f"{layout} sar"


PEOPLE_3 = [{"x": 0.1, "y": 0.5, "zoom": 1.0}, {"x": 0.5, "y": 0.45, "zoom": 2.5}, {"x": 0.93, "y": 0.6, "zoom": 3.0}]


def test_split_chain_reads_one_source():
    chain = layout_filter(SegmentGeometry("people_split", {"people": PEOPLE_3}, 1280, 720), "in", "out", uid="4")
    assert chain.startswith("[in]split=3[") and "vstack=inputs=3[out]" in chain


def test_split_chain_is_side_by_side_on_a_wide_canvas():
    geo = SegmentGeometry("people_split", {"people": PEOPLE_3[:2]}, 1920, 1080)
    chain = layout_filter(geo, "in", "out", uid="0", canvas=CANVASES["16:9"])
    assert chain == (
        "[in]split=2[p0_0][p0_1];"
        "[p0_0]crop=960:1080:0:0,scale=960:1080,setsar=1[q0_0];"
        "[p0_1]crop=384:432:768:270,scale=960:1080,setsar=1[q0_1];"
        "[q0_0][q0_1]hstack=inputs=2[out]"
    )


@pytest.mark.parametrize("aspect", ["9:16", "1:1", "16:9"])
@pytest.mark.parametrize("layout", ["face_crop", "gameplay_full", "fit_blur", "fit_solid", "facecam_gameplay", "facecam_full", "stack", "people_split"])
def test_layouts_under_panel_output_picture_area_size(aspect, layout):
    from app.domain.canvas import picture_canvas

    canvas = CANVASES[aspect]
    area = picture_canvas(canvas, 300 if aspect == "9:16" else 200)
    params = (
        {"people": PEOPLE_3[:2]} if layout == "people_split"
        else {"split": 0.45, "top": {"x": 0.5, "zoom": 1.0}, "bottom": {"x": 0.5, "zoom": 1.0}} if layout == "stack"
        else {"split": 0.34, "game_x": 0.5} if layout == "facecam_gameplay"
        else {"x": 0.5, "zoom": 1.0} if layout in ("face_crop", "gameplay_full")
        else {}
    )
    geo = SegmentGeometry(layout, params, 1920, 1080, facecam_box=BOX_78)
    chain = layout_filter(
        geo, "in0", "out0", secondary_label="sec0" if layout == "stack" else None,
        secondary_size=(1080, 1920) if layout == "stack" else None, uid="0", canvas=area,
    )
    if layout == "fit_solid":
        assert f"s={area.width}x{area.height}:" in chain, chain
    elif layout in ("people_split", "facecam_gameplay", "stack"):
        # Each branch ends either at `scale=W:H,setsar=1[...]` or at a blur bg `crop=W:H,boxblur=...`
        part_sizes = [
            (int(m[0] or m[2]), int(m[1] or m[3]))
            for m in re.findall(r"crop=(\d+):(\d+),boxblur|scale=(\d+):(\d+),setsar=1\[(?!fgs)", chain)
        ]
        axis = 0 if canvas.is_wide else 1
        assert len(part_sizes) == 2, (part_sizes, chain)
        assert sum(s[axis] for s in part_sizes) == (area.width if canvas.is_wide else area.height), (part_sizes, chain)
        assert {s[1 - axis] for s in part_sizes} == {area.height if canvas.is_wide else area.width}, (part_sizes, chain)
    else:
        assert f"scale={area.width}:{area.height}" in chain or f"crop={area.width}:{area.height},boxblur" in chain, chain
    if layout == "people_split":
        if canvas.is_wide:
            assert "hstack=inputs=2" in chain
        else:
            assert "vstack=inputs=2" in chain


def test_panel_face_crop_two_different_sources_use_own_sizes():
    from app.domain.canvas import picture_canvas

    area = picture_canvas(CANVASES["9:16"], 414)
    wide_chain = layout_filter(SegmentGeometry("face_crop", {"x": 0.5, "zoom": 1.0}, 1920, 1080), "in0", "out0", canvas=area)
    tall_chain = layout_filter(SegmentGeometry("face_crop", {"x": 0.5, "zoom": 1.0}, 1080, 1920), "in0", "out0", canvas=area)
    assert "crop=774:1080:" in wide_chain and "boxblur" not in wide_chain
    assert "boxblur" in tall_chain and "scale=848:1506" in tall_chain
