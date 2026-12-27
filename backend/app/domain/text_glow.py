"""Shared text glow and soft-shadow bounds and spread formula (V19c)."""
import json
import math
from functools import lru_cache
from typing import Any

from app.core.config import REPO_DIR

TEXT_GLOW_PATH = REPO_DIR / "shared" / "text_glow.json"


@lru_cache
def _load_text_glow() -> dict[str, Any]:
    return json.loads(TEXT_GLOW_PATH.read_text(encoding="utf-8"))


SPREAD_RATIO = float(_load_text_glow()["spread_ratio"])
SIGMA_PER_BLUR = float(_load_text_glow()["sigma_per_blur"])
SIZE_MIN = int(_load_text_glow()["size_min"])
SIZE_MAX = int(_load_text_glow()["size_max"])
SOFTNESS_MAX = int(_load_text_glow()["softness_max"])


def glow_spread(size: int) -> int:
    """Return the integer silhouette expansion in canvas px for glow ``size``, rounded half up."""
    return math.floor(size * SPREAD_RATIO + 0.5)
