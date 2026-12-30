"""What a card design receives and what it returns (V23)."""
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

import numpy as np

from app.domain.bumper import CardBumper, Preset
from app.domain.canvas import Canvas
from app.pipeline.render_v2 import LogoInput
from app.pipeline.text_box import BoxRect


@dataclass(frozen=True)
class Motion:
    """How a layer arrives. ``dx`` and ``dy`` are the distance it slides, in canvas sizes. ``zoom`` enlarges the
    layer by ``amount``: quickly, or with ``duration`` 0 slowly for as long as the card lasts."""

    kind: Literal["none", "slide", "pop", "zoom", "fade"] = "none"
    delay: float = 0.0
    duration: float = 0.35
    dx: float = 0.0
    dy: float = 0.0
    amount: float = 0.0


@dataclass(frozen=True)
class PicturePlace:
    """Which part of the chosen picture ``index`` is shown, as shares like the user's own ``x`` and ``focus_y``, and
    whether there is room to move it."""

    index: int
    x: float
    focus_y: float
    can_move_x: bool
    can_move_y: bool


@dataclass(frozen=True)
class Layer:
    """A picture whose top left corner ends at ``x``, ``y``; BGR covers everything, BGRA may be transparent.
    ``source`` is set for the layers that show one of the chosen pictures."""

    picture: np.ndarray
    x: float
    y: float
    motion: Motion = Motion()
    source: PicturePlace | None = None


@dataclass(frozen=True)
class CardScene:
    """Layers from back to front, the text over them, and what stands in front of that text."""

    layers: tuple[Layer, ...]
    text_ass: str | None
    front_layers: tuple[Layer, ...] = ()
    front_ass: str | None = None
    text_rect: BoxRect | None = None
    faces: tuple[BoxRect, ...] = ()


@dataclass(frozen=True)
class CardInput:
    """``cutout`` is how much every pixel of the first picture belongs to the person, for presets that need one."""

    canvas: Canvas
    spec: CardBumper
    preset: Preset
    pictures: tuple[np.ndarray, ...]
    cutout: np.ndarray | None
    label: tuple[str, dict] | None
    logo: LogoInput | None
    duration: float


SceneBuilder = Callable[[CardInput], CardScene]
