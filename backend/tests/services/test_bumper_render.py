"""V23: the order of a render with an intro or outro."""
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.domain.canvas import CANVASES
from app.pipeline.bumper_join import JoinPart
from app.pipeline.render import RenderError
from app.services import bumper_render
from app.services.bumper import BumperInputs, Segment
from app.services.bumper_render import RenderBumpers, render_with_bumpers
from tests.bumper_world import plain, teaser

SPEC = SimpleNamespace(duration=10.0)


def bumper(folder: Path, spec, position="intro") -> BumperInputs:
    return BumperInputs(folder, CANVASES["9:16"], position, spec, folder)


@pytest.fixture
def world(monkeypatch, tmp_path):
    """Records the steps; ``fail`` names one that breaks."""
    seen = SimpleNamespace(steps=[], fail=None, joined=None, tags=None, covers=[], videos=[], progress=[])

    def step(name):
        seen.steps.append(name)
        if seen.fail == name:
            raise RenderError("RENDER_FAILED", name)

    def render(_spec, out_dir, on_progress):
        step("klip")
        on_progress(5.0)
        on_progress(10.0)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "final.mp4").write_bytes(b"klip")
        return out_dir / "final.mp4"

    def make(inputs, size, *, tags, cover=None):
        step(inputs.position)
        seen.covers.append(cover)
        seen.videos.append(inputs.video)
        assert size == (1080, 1920) and tags == "tanda klip"
        return Segment(inputs.folder / f"{inputs.position}.mp4", 60, "k", False)

    def join(parts, work, final):
        step("sambung")
        seen.joined = parts
        final.write_bytes(b"baru")

    monkeypatch.setattr(bumper_render, "load_card", lambda _inputs: step("gambar"))
    monkeypatch.setattr(bumper_render, "make_segment", make)
    monkeypatch.setattr(bumper_render, "read_color_tags", lambda _path: "tanda klip")
    monkeypatch.setattr(bumper_render, "clip_part", lambda path, fade_out_s: JoinPart(path, 300, fade_out_s))
    monkeypatch.setattr(bumper_render, "join_parts", join)
    (tmp_path / "final.mp4").write_bytes(b"lama")
    seen.out = tmp_path
    seen.run = lambda bumpers: render_with_bumpers(render, SPEC, tmp_path, bumpers, on_progress=seen.progress.append)
    return seen


def test_pictures_first_then_the_clip_then_the_join(world):
    cover = Path("sampul.jpg")
    out = world.run(RenderBumpers(bumper(world.out, plain()), bumper(world.out, plain(), "outro"), cover))
    assert world.steps == ["gambar", "gambar", "klip", "intro", "outro", "sambung"]
    assert world.covers == [cover, None]
    assert world.joined == [JoinPart(world.out / "intro.mp4", 60),
                            JoinPart(world.out / "parts" / "final.mp4", 300, 0.03), JoinPart(world.out / "outro.mp4", 60)]
    assert out == world.out / "final.mp4" and out.read_bytes() == b"baru" and not (world.out / "parts").exists()


def test_the_end_of_the_clip_only_fades_before_an_outro(world):
    world.run(RenderBumpers(bumper(world.out, plain()), None))
    assert world.joined[-1].fade_out_s == 0


def test_a_teaser_is_cut_from_the_new_clip(world):
    world.run(RenderBumpers(bumper(world.out, teaser()), None))
    assert world.steps[0] == "klip" and world.videos == [world.out / "parts" / "final.mp4"]


def test_progress_only_goes_forward_and_ends_full(world):
    world.run(RenderBumpers(bumper(world.out, plain()), None))
    assert world.progress == sorted(world.progress) and world.progress[-1] == 10.0
    assert world.progress[1] == pytest.approx(8.5)


@pytest.mark.parametrize("step", ["gambar", "klip", "intro", "sambung"])
def test_a_failure_keeps_the_old_video(world, step):
    world.fail = step
    with pytest.raises(RenderError):
        world.run(RenderBumpers(bumper(world.out, plain()), None))
    assert (world.out / "final.mp4").read_bytes() == b"lama" and not (world.out / "parts").exists()
    assert ("klip" in world.steps) == (step != "gambar")


