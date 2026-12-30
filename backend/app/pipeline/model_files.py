"""Model files that are downloaded the first time they are needed."""
import hashlib
import logging
import os
from pathlib import Path
from uuid import uuid4

log = logging.getLogger(__name__)

DOWNLOAD_TIMEOUT_S = 120


class ModelUnavailable(RuntimeError):
    """The model is not on this computer and could not be downloaded."""


def _partial_path(path: Path) -> Path:
    """A name of its own for every download: the server and the worker may both need the model at the same time."""
    return path.with_name(f"{path.name}.{uuid4().hex}.part")


def _download(url: str, target: Path) -> str:
    """Save ``url`` as ``target`` and return the SHA-256 of what arrived."""
    import httpx

    digest = hashlib.sha256()
    try:
        with httpx.stream("GET", url, timeout=DOWNLOAD_TIMEOUT_S, follow_redirects=True) as response:
            response.raise_for_status()
            with target.open("wb") as file:
                for chunk in response.iter_bytes():
                    digest.update(chunk)
                    file.write(chunk)
    except (httpx.HTTPError, OSError) as exc:
        log.warning("Model dari %s gagal diunduh: %s", url, exc)
        raise ModelUnavailable("Model gagal diunduh.") from exc
    return digest.hexdigest()


def ensure_model(path: Path, url: str, sha256: str | None = None) -> Path:
    """``path``, downloaded from ``url`` when it is missing. A download with another ``sha256`` is thrown away."""
    if path.exists():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = _partial_path(path)
    try:
        found = _download(url, partial)
        if sha256 is not None and found != sha256:
            raise ModelUnavailable(f"Isi {path.name} yang terunduh tidak cocok.")
        os.replace(partial, path)
    except OSError as exc:
        # Windows refuses to replace a file that somebody reads: then the other download was simply faster.
        if not path.exists():
            raise ModelUnavailable(f"Model {path.name} tidak bisa disimpan.") from exc
    finally:
        partial.unlink(missing_ok=True)
    return path
