from collections.abc import Callable
import json
import os
from pathlib import Path
from typing import Any, TextIO

from app.core.config import Settings


def _atomic_write(path: Path, write: Callable[[TextIO], None]) -> None:
    """Write via a sibling ``.tmp`` file, fsync, and replace atomically."""
    tmp = path.with_name(path.name + ".tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            write(f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def atomic_write_json(path: Path, data: Any) -> None:
    """Write JSON so readers never see a half-written file."""
    _atomic_write(path, lambda f: json.dump(data, f, ensure_ascii=False, indent=1))


def atomic_write_text(path: Path, text: str) -> None:
    """Write UTF-8 text so readers never see a half-written file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write(path, lambda f: f.write(text))


def read_json(path: Path) -> Any | None:
    """Return parsed JSON, or None when the file is missing or torn."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
        return None


def project_dir(settings: Settings, project_id: str) -> Path:
    d = Path(settings.data_dir) / "projects" / project_id
    d.mkdir(parents=True, exist_ok=True)
    return d
