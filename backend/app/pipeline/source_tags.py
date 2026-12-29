"""Read where a local video came from out of the tags its downloader wrote (V21)."""
import json
import logging
import subprocess
from pathlib import Path

from app.domain.source_label import SourcePlatform, source_from_tags

log = logging.getLogger(__name__)

READ_TAGS_TIMEOUT_S = 60


def read_file_source(path: Path) -> tuple[SourcePlatform | None, str | None]:
    """Platform and uploader name of ``path``; an unreadable file only means the name is unknown."""
    try:
        proc = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format_tags", "-of", "json", str(path)],
            # ffprobe always prints UTF-8; the Windows default codepage would garble non-Latin names.
            capture_output=True, encoding="utf-8", errors="replace", check=True, timeout=READ_TAGS_TIMEOUT_S,
        )
        data = json.loads(proc.stdout or "{}")
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError) as exc:
        log.warning("Tidak bisa membaca asal video dari file %s: %s", path.name, exc)
        return None, None
    fmt = data.get("format") if isinstance(data, dict) else None
    tags = fmt.get("tags") if isinstance(fmt, dict) else None
    return source_from_tags(tags) if isinstance(tags, dict) else (None, None)
