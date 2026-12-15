"""Bundled font catalog and ASS style resolution (S4)."""
import json
from functools import lru_cache

from pydantic import BaseModel

from app.core.config import REPO_DIR
from app.core.errors import AppError

FONTS_PATH = REPO_DIR / "shared" / "fonts.json"
FONTS_DIR = REPO_DIR / "backend" / "assets" / "fonts"


class Font(BaseModel):
    family: str
    ass_family: str
    bold: bool = False
    file: str
    license: str
    scripts: list[str]
    fallback: bool = False
    ass_em_scale: float = 1.0


@lru_cache
def _load() -> tuple[Font, ...]:
    raw = json.loads(FONTS_PATH.read_text(encoding="utf-8"))
    return tuple(Font.model_validate(entry) for entry in raw)


@lru_cache
def _by_family() -> dict[str, Font]:
    return {font.family: font for font in _load()}


def load_fonts() -> list[Font]:
    """Return a deep copy of all bundled fonts from the catalog."""
    return [font.model_copy(deep=True) for font in _load()]


def selectable_families() -> list[str]:
    """Return user-selectable (non-fallback) font families in catalog order."""
    return [font.family for font in _load() if not font.fallback]


def font_info(family: str) -> Font:
    """Return catalog metadata for ``family`` or raise ``AppError('VALIDATION', ...)``."""
    font = _by_family().get(family)
    if font is None:
        raise AppError("VALIDATION", f"Font '{family}' tidak ada di katalog.")
    return font.model_copy(deep=True)


def font_file(family: str) -> str:
    """Return the bundled font filename for ``family``."""
    return font_info(family).file


def ass_font_spec(family: str) -> tuple[str, int]:
    """Return ``(ass_family, ass_bold)`` for ``family`` (``-1`` when bold, else ``0``)."""
    info = font_info(family)
    return info.ass_family, (-1 if info.bold else 0)
