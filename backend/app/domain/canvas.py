"""Output canvas of a clip: the aspect table shared with the editor, and what depends only on canvas size."""
import copy
import json
import math
from dataclasses import dataclass

from app.core.config import REPO_DIR
from app.core.errors import AppError

CANVAS_TABLE_PATH = REPO_DIR / "shared" / "canvas_aspects.json"

CAPTION_SIDE_MARGIN_PX = 60


@dataclass(frozen=True)
class SafeArea:
    """Margins platform controls may cover, in percent of the canvas side."""

    top: float
    bottom: float
    left: float
    right: float


@dataclass(frozen=True)
class Canvas:
    """One output aspect. ``legacy_framing`` keeps the pre-V20 crop rules, which must not change."""

    id: str
    width: int
    height: int
    label: str
    note: str
    safe_area_pct: SafeArea
    legacy_framing: bool
    full: "Canvas | None" = None

    @property
    def center_x(self) -> int:
        return self.width // 2

    @property
    def center_y(self) -> int:
        return self.height // 2

    @property
    def caption_max_width(self) -> float:
        return float(self.width - 2 * CAPTION_SIDE_MARGIN_PX)

    @property
    def is_wide(self) -> bool:
        base = self.full if self.full is not None else self
        return base.width > base.height


def picture_canvas(canvas: Canvas, top: int) -> Canvas:
    """Shorter canvas below a title panel of height ``top``, remembering ``canvas`` for orientation rules."""
    if top == 0:
        return canvas
    if top < 0 or top >= canvas.height:
        raise AppError("VALIDATION", "Tinggi panel judul melebihi tinggi kanvas.", status=422)
    return Canvas(
        id=canvas.id,
        width=canvas.width,
        height=canvas.height - top,
        label=canvas.label,
        note=canvas.note,
        safe_area_pct=canvas.safe_area_pct,
        legacy_framing=False,
        full=canvas,
    )


def _load_canvases(table: dict) -> dict[str, Canvas]:
    return {
        row["id"]: Canvas(**{**row, "safe_area_pct": SafeArea(**row["safe_area_pct"])})
        for row in table["aspects"]
    }


_TABLE = json.loads(CANVAS_TABLE_PATH.read_text(encoding="utf-8"))

CANVASES: dict[str, Canvas] = _load_canvases(_TABLE)
DEFAULT_ASPECT: str = _TABLE["default"]
DEFAULT_CANVAS: Canvas = CANVASES[DEFAULT_ASPECT]
MAX_CANVAS_WIDTH: int = max(canvas.width for canvas in CANVASES.values())
REFERENCE_HEIGHT: int = _TABLE["reference_height"]
NARROW_FOCUS_Y: float = _TABLE["framing"]["narrow_focus_y"]
NARROW_TOLERANCE: float = _TABLE["framing"]["narrow_tolerance"]


def canvas_for(aspect: object) -> Canvas:
    """Return the canvas for a stored aspect id; anything outside the table is a validation error."""
    canvas = CANVASES.get(aspect) if isinstance(aspect, str) else None
    if canvas is None:
        raise AppError("VALIDATION", f"Rasio harus salah satu dari: {', '.join(CANVASES)}.", status=422)
    return canvas


def _round_half_up(value: float) -> int:
    """Round like the editor does; Python's ``round`` goes to the even neighbour instead."""
    return math.floor(value + 0.5)


def scale_offset_y(offset_y: int, canvas: Canvas) -> int:
    """Turn a stored offset (px on the 1920 px tall reference canvas) into px on ``canvas``."""
    return _round_half_up(offset_y * canvas.height / REFERENCE_HEIGHT)


def style_for_canvas(style: dict, canvas: Canvas) -> dict:
    """Copy of ``style`` with text offsets in canvas px. Call once per render, before any text layout."""
    out = copy.deepcopy(style)
    for part in ("subtitle", "hook"):
        position = out[part]["position"]
        position["offset_y"] = scale_offset_y(position["offset_y"], canvas)
    return out


def hook_max_chars(base: int, canvas: Canvas) -> int:
    """Widen the hook's 9:16 line limit ``base`` in proportion to the text width of ``canvas``."""
    return max(1, _round_half_up(base * canvas.caption_max_width / DEFAULT_CANVAS.caption_max_width))
