"""Writing an uploaded file to disk without reading it into memory."""
from pathlib import Path
from typing import BinaryIO

from app.services._common import err

_CHUNK_BYTES = 1024 * 1024


def copy_limited(source: BinaryIO, target: Path, max_mb: int) -> None:
    written = 0
    with target.open("wb") as out:
        while chunk := source.read(_CHUNK_BYTES):
            written += len(chunk)
            if written > max_mb * _CHUNK_BYTES:
                raise err("VALIDATION", f"Ukuran berkas maksimal {max_mb} MB.")
            out.write(chunk)
