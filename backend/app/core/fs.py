from collections.abc import Callable
import json
import logging
import os
import shutil
import time
from pathlib import Path
from typing import Any, TextIO

from app.core.config import Settings

log = logging.getLogger(__name__)

_LEFTOVER_AFTER_S = 3600  # longer than any step that writes a temporary file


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


def remove_leftovers(folder: Path, pattern: str) -> None:
    """Delete temporary files and folders that a crash left behind; younger ones may still be in use."""
    oldest = time.time() - _LEFTOVER_AFTER_S
    for path in folder.glob(pattern):
        try:
            if path.stat().st_mtime > oldest:
                continue
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()
        except OSError as exc:  # gone already, or open in another program; the next call tries again
            log.debug("Sisa %s belum bisa dihapus: %s", path, exc)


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
