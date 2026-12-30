"""Turn a card scene into a short video, or into one still picture of it (V23)."""
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from app.domain.bumper import FRAME_RATE
from app.domain.canvas import Canvas
from app.domain.fonts import FONTS_DIR
from app.pipeline.bumper_art import write_png
from app.pipeline.bumper_scenes.types import CardScene, Layer, Motion
from app.pipeline.bumper_segment import (
    DEFAULT_TAGS,
    ColorTags,
    FadeSpec,
    SoundInput,
    last_steps,
    output_args,
    picture_fade,
    sound_input,
    tagged,
)
from app.pipeline.cover_image import JPEG_QUALITY
from app.pipeline.render import escape_filter_path
from app.pipeline.subtitles import fmt_num

_BACK = 1.7  # how far a "pop" overshoots before it settles
_MIN_POP_PX = 2


@dataclass(frozen=True)
class LayerFile:
    path: Path
    size: tuple[int, int]
    x: float
    y: float
    motion: Motion
    opaque: bool


@dataclass(frozen=True)
class SceneFiles:
    layers: tuple[LayerFile, ...]
    text_ass: Path | None
    front_layers: tuple[LayerFile, ...]
    front_ass: Path | None


@dataclass(frozen=True)
class _Clock:
    """The time in ffmpeg expressions: running for a video, one fixed moment for a still."""

    time: str
    zoom_time: str
    duration: float
    still_at: float | None = None

    def progress(self, motion: Motion, time: str) -> str:
        length = motion.duration or self.duration
        return f"clip(({time}-{fmt_num(motion.delay)})/{fmt_num(length)},0,1)"


def write_scene(scene: CardScene, folder: Path) -> SceneFiles:
    """The scene as files, because ffmpeg reads pictures and ASS documents from disk."""
    def layers(name: str, found: tuple[Layer, ...]) -> Iterator[LayerFile]:
        for i, layer in enumerate(found):
            path = folder / f"{name}_{i}.png"
            write_png(path, layer.picture)
            height, width, channels = layer.picture.shape
            yield LayerFile(path, (width, height), layer.x, layer.y, layer.motion, channels == 3)

    def document(name: str, text: str | None) -> Path | None:
        if text is None:
            return None
        path = folder / f"{name}.ass"
        path.write_text(text, encoding="utf-8")
        return path

    return SceneFiles(tuple(layers("back", scene.layers)), document("text", scene.text_ass),
                      tuple(layers("front", scene.front_layers)), document("front", scene.front_ass))


def _eased(progress: str) -> str:
    return f"(1-pow(1-{progress},3))"


def _zoom(layer: LayerFile, clock: _Clock) -> str:
    """Enlarge inside the layer's own edges. Corners between pixels keep slow movement smooth; ``zoompan`` and a
    ``scale`` per frame jump from pixel to pixel."""
    progress = clock.progress(layer.motion, clock.zoom_time)
    if layer.motion.duration:
        progress = _eased(progress)
    inset = f"(1-1/(1+{fmt_num(layer.motion.amount)}*{progress}))/2"
    left, right, top, bottom = f"W*{inset}", f"W-W*{inset}", f"H*{inset}", f"H-H*{inset}"
    corners = f"x0='{left}':y0='{top}':x1='{right}':y1='{top}':x2='{left}':y2='{bottom}':x3='{right}':y3='{bottom}'"
    return f"perspective={corners}:interpolation=cubic:eval=frame"


def _layer_filters(layer: LayerFile, clock: _Clock) -> str:
    # Each picture gets its bt709 values itself; otherwise ffmpeg would convert it with the bt601 matrix.
    pixels = "yuv420p" if layer.opaque else "yuva420p"
    chain = [f"scale=out_color_matrix=bt709:out_range=tv,format={pixels},setsar=1"]
    motion = layer.motion
    if motion.kind == "zoom":
        chain.append(_zoom(layer, clock))
    elif motion.kind == "fade" and clock.still_at is None:
        chain.append(f"fade=t=in:st={fmt_num(motion.delay)}:d={fmt_num(motion.duration)}:alpha=1")
    elif motion.kind == "fade":
        share = max(0.0, min(1.0, (clock.still_at - motion.delay) / motion.duration))
        chain.append(f"colorchannelmixer=aa={fmt_num(share)}")
    elif motion.kind == "pop":
        rest = f"({clock.progress(motion, clock.time)}-1)"
        size = f"(1+{fmt_num(_BACK + 1)}*pow({rest},3)+{fmt_num(_BACK)}*pow({rest},2))"
        width, height = (f"max({_MIN_POP_PX},round({side}*{size}))" for side in layer.size)
        chain.append(f"scale=w='{width}':h='{height}':flags=bicubic:eval=frame")
    return ",".join(chain)


def _position(layer: LayerFile, canvas: Canvas, clock: _Clock) -> str:
    if layer.motion.kind == "pop":
        centre = layer.x + layer.size[0] / 2, layer.y + layer.size[1] / 2
        return f"x='{fmt_num(centre[0])}-w/2':y='{fmt_num(centre[1])}-h/2'"
    if layer.motion.kind == "slide":
        away = f"(1-{_eased(clock.progress(layer.motion, clock.time))})"
        x = f"{fmt_num(layer.x)}+{fmt_num(layer.motion.dx * canvas.width)}*{away}"
        y = f"{fmt_num(layer.y)}+{fmt_num(layer.motion.dy * canvas.height)}*{away}"
        return f"x='{x}':y='{y}'"
    return f"x={round(layer.x)}:y={round(layer.y)}"


def _text_filter(path: Path) -> str:
    return f"ass=filename={escape_filter_path(path)}:fontsdir={escape_filter_path(FONTS_DIR)}"


def _picture_graph(files: SceneFiles, canvas: Canvas, clock: _Clock) -> list[str]:
    """Graph parts from the layer inputs to ``[card]``, a picture of canvas size in bt709."""
    parts = [f"[0:v]{_layer_filters(files.layers[0], clock)},{tagged(DEFAULT_TAGS)}[p0]"]
    index, last = 0, "p0"
    groups = ((files.layers[1:], files.text_ass, "a"), (files.front_layers, files.front_ass, "b"))
    for layers, text, name in groups:
        for layer in layers:
            index += 1
            popping = layer.motion.kind == "pop" and clock.still_at is None
            shown = f":enable='gte(t,{fmt_num(layer.motion.delay)})'" if popping else ""
            parts.append(f"[{index}:v]{_layer_filters(layer, clock)}[l{index}]")
            parts.append(f"[{last}][l{index}]overlay={_position(layer, canvas, clock)}:eval=frame{shown}[p{index}]")
            last = f"p{index}"
        if text is not None:
            parts.append(f"[{last}]{_text_filter(text)}[{name}]")
            last = name
    parts.append(f"[{last}]null[card]")
    return parts


def _picture_inputs(files: SceneFiles, duration: float) -> list[str]:
    inputs = []
    for layer in (*files.layers, *files.front_layers):
        inputs += ["-loop", "1", "-framerate", str(FRAME_RATE), "-t", fmt_num(duration), "-i", str(layer.path)]
    return inputs


def card_command(
    scene_files: SceneFiles, canvas: Canvas, frames: int, out: Path, *, sound: SoundInput | None, fade: FadeSpec,
    tags: ColorTags, cover: Path | None, out_size: tuple[int, int],
) -> list[str]:
    duration = frames / FRAME_RATE
    parts = _picture_graph(scene_files, canvas, _Clock("t", f"on/{FRAME_RATE}", duration))
    parts.append(f"[card]{picture_fade(fade, duration)}[faded]")
    count = len(scene_files.layers) + len(scene_files.front_layers)
    sound_args, sound_part = sound_input(count, sound, fade, duration)
    cover_args, last_parts = last_steps(count + 1, cover, canvas, tags, out_size)
    return ["ffmpeg", "-v", "error", "-y", *_picture_inputs(scene_files, duration), *sound_args, *cover_args,
            "-filter_complex", ";".join([*parts, sound_part, *last_parts]), *output_args(frames, out)]


def still_command(
    scene_files: SceneFiles, canvas: Canvas, at: float, out: Path, out_size: tuple[int, int]
) -> list[str]:
    """The last frame of a card that ends just after ``at``, without rendering the video."""
    moment, one_frame = fmt_num(at), 1 / FRAME_RATE
    parts = _picture_graph(scene_files, canvas, _Clock(moment, moment, at + one_frame, still_at=at))
    # The texts read their time from the frame, everything else has it written into its expression.
    parts[0] = parts[0].replace("[0:v]", f"[0:v]setpts=PTS+{moment}/TB,", 1)
    parts.append(f"[card]scale={out_size[0]}:{out_size[1]}:flags=area:in_color_matrix=bt709,format=bgr24[v]")
    inputs = []
    for layer in (*scene_files.layers, *scene_files.front_layers):
        inputs += ["-i", str(layer.path)]
    return ["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(parts), "-map", "[v]",
            "-frames:v", "1", "-q:v", str(JPEG_QUALITY), str(out)]
