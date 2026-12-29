"""Text of ``captions.txt``: the captions of every platform with the source credit line (V21)."""
from sqlalchemy import Engine

from app.db.engine import session_scope
from app.db.tables import Clip, Project
from app.domain.clip_doc import _caption
from app.domain.source_label import clip_credit_text

_PLATFORMS = (("TIKTOK", "tiktok"), ("INSTAGRAM REELS", "reels"), ("YOUTUBE SHORTS", "shorts"))


def captions_text(captions: dict, credit: str = "") -> str:
    """``credit`` goes between the caption and the hashtags; it is never stored in the captions themselves."""
    out: list[str] = []
    for name, key in _PLATFORMS:
        cap = _caption(captions, key)
        body = "\n\n".join(part for part in (cap.caption, credit) if part)
        out += [f"=== {name} ===", f"Judul: {cap.title}", body, " ".join(cap.hashtags), ""]
    return "\n".join(out)


def clip_captions_text(engine: Engine, clip: Clip) -> str:
    """Captions of ``clip`` with the source name as it is now."""
    with session_scope(engine) as s:
        project = s.get(Project, clip.project_id) if clip.project_id else None
        return captions_text(clip.captions, clip_credit_text(clip, project))
