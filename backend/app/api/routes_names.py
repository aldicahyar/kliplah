"""Previously used person names across a project's clips (V25c)."""
import logging
from collections import Counter

from fastapi import APIRouter, Depends
from sqlalchemy import Engine
from sqlmodel import select

from app.api.deps import get_engine_dep
from app.api.schemas import ERROR_RESPONSES, PersonNamesOut
from app.db.engine import session_scope
from app.db.tables import Clip, Project
from app.domain.person_name import clean_person_text
from app.services._common import fetch

log = logging.getLogger(__name__)
MAX_SUGGESTED_NAMES = 20

router = APIRouter(prefix="/projects/{project_id}", tags=["names"], responses=ERROR_RESPONSES)


def _record_person(raw: object, counts: Counter[tuple[str, str]], clip_id: str) -> None:
    if not isinstance(raw, dict):
        log.warning("Lewati data nama orang rusak di klip %s: bukan objek", clip_id)
        return
    name_raw = raw.get("name")
    role_raw = raw.get("role", "")
    if not isinstance(name_raw, str) or (role_raw is not None and not isinstance(role_raw, str)):
        log.warning("Lewati data nama orang rusak di klip %s: tipe tidak valid", clip_id)
        return
    name = clean_person_text(name_raw)
    if not name:
        return
    role = clean_person_text(role_raw or "")
    counts[(name, role)] += 1


def _collect_clip_names(segments: object, counts: Counter[tuple[str, str]], clip_id: str) -> None:
    if not isinstance(segments, list):
        log.warning("Lewati layout_segments rusak di klip %s: bukan daftar", clip_id)
        return
    for seg in segments:
        if not isinstance(seg, dict):
            log.warning("Lewati bagian bingkai rusak di klip %s: bukan objek", clip_id)
            continue
        if seg.get("layout") == "people_split":
            people = (seg.get("params") or {}).get("people")
            if isinstance(people, list):
                for person in people:
                    if isinstance(person, dict) and "name" in person:
                        _record_person(person, counts, clip_id)
        elif seg.get("person") is not None:
            _record_person(seg["person"], counts, clip_id)


@router.get(
    "/person-names",
    response_model=PersonNamesOut,
    summary="Daftar pasangan nama dan peran yang pernah dipakai di project",
)
def list_person_names(project_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    with session_scope(engine) as s:
        fetch(s, Project, project_id, "Project")
        rows = s.exec(select(Clip.id, Clip.layout_segments).where(Clip.project_id == project_id)).all()
    counts: Counter[tuple[str, str]] = Counter()
    for clip_id, segments in rows:
        _collect_clip_names(segments, counts, clip_id)
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0][0].lower(), item[0][1].lower()))
    return {"names": [{"name": name, "role": role} for (name, role), _ in ranked[:MAX_SUGGESTED_NAMES]]}
