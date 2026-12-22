"""Catalogue of the bundled sound effects (V17). The files are made by ``scripts/make_sfx.py``."""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from app.core.config import BACKEND_DIR

SFX_SET_PATH = BACKEND_DIR / "app" / "data" / "sfx_set.json"
SFX_DIR = BACKEND_DIR / "assets" / "sfx"


@dataclass(frozen=True)
class SfxEntry:
    id: str
    label: str
    file: str
    duration_sec: float
    author: str
    source_url: str
    license: str


@lru_cache
def load_sfx_set() -> tuple[SfxEntry, ...]:
    raw = json.loads(SFX_SET_PATH.read_text(encoding="utf-8"))
    return tuple(SfxEntry(**{name: entry[name] for name in SfxEntry.__dataclass_fields__}) for entry in raw)


def sfx_path(sound_id: str) -> Path | None:
    """File of a bundled sound; ``None`` for an id outside the catalogue."""
    entry = next((e for e in load_sfx_set() if e.id == sound_id), None)
    return None if entry is None else SFX_DIR / entry.file
