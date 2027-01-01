"""Previously used person names across a project's clips (V25c)."""
from fastapi import APIRouter, Depends
from sqlalchemy import Engine

from app.api.deps import get_engine_dep
from app.api.schemas import ERROR_RESPONSES, PersonNamesOut
from app.services import person_names

router = APIRouter(prefix="/projects/{project_id}", tags=["names"], responses=ERROR_RESPONSES)


@router.get(
    "/person-names",
    response_model=PersonNamesOut,
    summary="Daftar pasangan nama dan peran yang pernah dipakai di project",
)
def list_person_names(project_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return {"names": person_names.list_person_names(engine, project_id)}
