"""ffmpeg graph of the audio mix, and proof that clips without audio settings keep the old command (V17a Task 5)."""
import json
from dataclasses import replace
from pathlib import Path

from app.pipeline.audio_mix import AudioMix, MusicInput, SfxInput, audio_mix_filters
from app.pipeline.render_v2 import PieceInput, PreviewWindow, RenderSpec, SegmentSpec, build_render_command_v2
from tests.pipeline.test_render_v2_snapshot_v15e import _base_spec, _norm

SNAP_PATH = Path(__file__).resolve().parent / "snapshots" / "v17_no_audio_cmd.json"
OUT = Path("out/final.partial.mp4")
LIMITER = "aresample=192000,alimiter=limit=0.7943:attack=5:release=50:level=disabled:latency=1,aresample=48000"
READ = "aresample=48000,aformat=channel_layouts=stereo"
SONG = MusicInput(file_index=0, start=2.0, end=14.0, offset=7.25, gain=0.2, fade_in=0.5, fade_out=1.5)


def plain_spec(has_audio: bool = True) -> RenderSpec:
    return RenderSpec(
        pieces=[PieceInput(Path("media/a.mp4"), 3.0, 13.0, 1920, 1080, has_audio)],
        segments=[SegmentSpec(0.0, 4.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0}),
                  SegmentSpec(4.0, 10.0, 0, "fit_blur", {"y": 0.0, "scale": 1.0})],
        ass_path=Path("out/subs.ass"), fonts_dir=Path("assets/fonts"))


def snapshot_specs() -> dict[str, RenderSpec]:
    return {"plain": plain_spec(), "silent": plain_spec(has_audio=False), "full": _base_spec()}


def mix(**fields) -> AudioMix:
    base = {"voice_gain": 1.0, "files": (Path("lagu.flac"), Path("pop.flac"), Path("ding.flac")), "music": SONG,
            "sfx": (SfxInput(1, 0.0, 0.8), SfxInput(2, 4.2, 0.4), SfxInput(1, 11.95, 0.8))}
    return AudioMix(**{**base, **fields})


def graph_of(cmd: list[str]) -> str:
    return cmd[cmd.index("-filter_complex") + 1]


def test_no_audio_mix_command_unchanged():
    snapshots = json.loads(SNAP_PATH.read_text(encoding="utf-8"))
    for name, spec in snapshot_specs().items():
        assert _norm(build_render_command_v2(spec, OUT)) == snapshots[name], name


def test_filters_music_and_sfx():
    assert audio_mix_filters(mix(voice_gain=0.997631), 5, "ac", "ao") == [
        "[ac]volume=0.997631[amv]",
        f"[5:a]{READ},atrim=start=7.25,asetpts=PTS-STARTPTS,aloop=loop=-1:size=2000000000,asetpts=N/SR/TB,"
        "atrim=duration=12,volume=0.2,afade=t=in:st=0:d=0.5,afade=t=out:st=10.5:d=1.5,adelay=2000:all=1[amm]",
        f"[6:a]{READ},asplit=2[amf1_0][amf1_1]",
        "[amf1_0]volume=0.8,adelay=0:all=1[am0]",
        "[amf1_1]volume=0.8,adelay=11950:all=1[am2]",
        f"[7:a]{READ}[amf2_0]",
        "[amf2_0]volume=0.4,adelay=4200:all=1[am1]",
        f"[amv][amm][am0][am1][am2]amix=inputs=5:duration=first:normalize=0,{LIMITER}[ao]",
    ]


def test_filters_voice_only():
    parts = audio_mix_filters(mix(voice_gain=0.5, files=(), music=None, sfx=()), 1, "ac", "ao")
    assert parts == ["[ac]volume=0.5[amv]", f"[amv]{LIMITER}[ao]"]


def test_zero_fades_omitted_and_long_fades_clamped():
    flat = audio_mix_filters(mix(music=replace(SONG, fade_in=0.0, fade_out=0.0), sfx=()), 1, "ac", "ao")
    assert "afade" not in ";".join(flat)
    short = audio_mix_filters(mix(music=replace(SONG, end=4.0, fade_in=5.0, fade_out=5.0), sfx=()), 1, "ac", "ao")
    assert "afade=t=in:st=0:d=2,afade=t=out:st=0:d=2," in ";".join(short)


def test_audio_inputs_come_last_and_loudnorm_is_gone():
    cmd = build_render_command_v2(replace(_base_spec(), audio_mix=mix()), OUT)
    inputs = [cmd[i + 1] for i, arg in enumerate(cmd) if arg == "-i"]
    assert inputs[-3:] == ["lagu.flac", "pop.flac", "ding.flac"]
    graph = graph_of(cmd)
    assert f"[{len(inputs) - 3}:a]" in graph and "loudnorm" not in graph
    assert cmd[cmd.index("-map") + 2:cmd.index("-map") + 4] == ["-map", "[ao]"]


def test_voice_is_joined_apart_from_the_picture():
    """One concat for both pads the sound of every part to whole frames, so the voice falls behind the effects."""
    graph = graph_of(build_render_command_v2(replace(plain_spec(), audio_mix=mix()), OUT))
    assert "[v0][v1]concat=n=2:v=1:a=0[vc]" in graph and "[a0][a1]concat=n=2:v=0:a=1[ac]" in graph
    assert "trim=end_frame=120[v0]" in graph and "trim=end_frame=180[v1]" in graph


def test_preview_command_ignores_audio():
    spec, window = _base_spec(), PreviewWindow(0.0, 8.0)
    assert (build_render_command_v2(replace(spec, audio_mix=mix()), OUT, window=window)
            == build_render_command_v2(spec, OUT, window=window))


def music_part(**fields) -> str:
    return audio_mix_filters(mix(music=replace(SONG, clip_duration=20.0, boost=2.25, **fields), sfx=()), 1, "ac", "ao")[1]


def test_auto_level_follows_clip_time_after_the_fades():
    plain, part = music_part(), music_part(quiet=((5.0, 8.0),))
    assert part == plain.replace(",adelay=", (
        ",asetnsamples=n=64:p=0,volume='1+1.25*max(0,min(1,min((t-3)/0.5,(6-t)/0.3)))':eval=frame:precision=float,"
        "adelay="))


def test_auto_level_skips_parts_without_music_and_slopes_at_the_edges():
    assert music_part(quiet=((0.0, 2.0), (14.0, 18.0))) == music_part()
    assert "'1+1.25*max(0,min(1,min(1,(3-t)/0.3)))'" in music_part(quiet=((0.0, 5.0),))
    whole = replace(SONG, clip_duration=14.0, boost=2.25, quiet=((9.0, 14.0),))
    part = audio_mix_filters(mix(music=whole, sfx=()), 1, "ac", "ao")[1]
    assert "'1+1.25*max(0,min(1,min((t-7)/0.5,1)))'" in part
