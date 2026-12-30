"""Render a clip with its intro and outro: the clip as always, then its bumpers, then the join (V23)."""
import shutil
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path

from sqlmodel import Session

from app.core.config import Settings
from app.db.tables import Clip
from app.domain.bumper import LIMITS, Bumpers, CardBumper, TeaserBumper, bumper_state, read_bumpers
from app.pipeline.bumper_join import JoinPart, clip_part, join_parts, read_color_tags
from app.pipeline.bumper_segment import ColorTags
from app.pipeline.render_v2 import RenderSpec
from app.services._common import err
from app.services.bumper import MOMENT_GONE, BumperInputs, bumper_inputs, load_card, make_segment

PARTS_DIR = "parts"
CLIP_SHARE = 0.85  # of the progress bar


@dataclass(frozen=True)
class RenderBumpers:
    """``cover`` is shown in the first frames of the intro instead of in the clip."""

    intro: BumperInputs | None
    outro: BumperInputs | None
    cover: Path | None = None


def check_bumpers(clip: Clip) -> Bumpers:
    """The stored intro and outro; refused when the moment of a teaser is no longer in the clip."""
    bumpers = read_bumpers(clip.bumpers)
    if bumper_state(bumpers.intro, clip.pieces) == "needs_moment":
        raise err("INVALID_STATE", MOMENT_GONE)
    return bumpers


def render_bumpers(
    session: Session, settings: Settings, clip: Clip, bumpers: Bumpers, cover: Path | None
) -> RenderBumpers:
    return RenderBumpers(
        intro=bumpers.intro and bumper_inputs(session, settings, clip, "intro", bumpers.intro),
        outro=bumpers.outro and bumper_inputs(session, settings, clip, "outro", bumpers.outro),
        cover=cover if bumpers.intro is not None else None)


def _part(inputs: BumperInputs, clip_video: Path, tags: ColorTags, cover: Path | None) -> JoinPart:
    if isinstance(inputs.spec, TeaserBumper):
        inputs = replace(inputs, video=clip_video)
    segment = make_segment(inputs, (inputs.canvas.width, inputs.canvas.height), tags=tags, cover=cover)
    return JoinPart(segment.path, segment.frames)


def _join(work: Path, final: Path, clip_video: Path, bumpers: RenderBumpers, on_step: Callable[[], None]) -> None:
    tags = read_color_tags(clip_video)
    softened = LIMITS["cut_fade_s"] if bumpers.outro is not None else 0.0
    parts = [clip_part(clip_video, softened)]
    if bumpers.intro is not None:
        parts.insert(0, _part(bumpers.intro, clip_video, tags, bumpers.cover))
        on_step()
    if bumpers.outro is not None:
        parts.append(_part(bumpers.outro, clip_video, tags, None))
        on_step()
    join_parts(parts, work, final)
    on_step()


def render_with_bumpers(
    render: Callable[..., Path], spec: RenderSpec, out_dir: Path, bumpers: RenderBumpers, *,
    on_progress: Callable[[float], None],
) -> Path:
    """Like ``render``. The old ``final.mp4`` stays until the new one is complete and checked."""
    work, final = out_dir / PARTS_DIR, out_dir / "final.mp4"
    used = [inputs for inputs in (bumpers.intro, bumpers.outro) if inputs is not None]
    steps, done = len(used) + 1, 0

    def on_step() -> None:
        nonlocal done
        done += 1
        on_progress(spec.duration * (CLIP_SHARE + (1 - CLIP_SHARE) * done / steps))

    try:
        for inputs in used:  # a missing picture has to show before the long part of the work
            if isinstance(inputs.spec, CardBumper):
                load_card(inputs)
        clip_video = render(spec, work, on_progress=lambda seconds: on_progress(seconds * CLIP_SHARE))
        _join(work, final, clip_video, bumpers, on_step)
    finally:
        shutil.rmtree(work, ignore_errors=True)  # a locked leftover is overwritten by the next render
    return final
