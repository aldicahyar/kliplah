"""Compilation routes: create and list multi-video compilation clips."""
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import Engine

from app.api.deps import get_engine_dep, get_settings_dep
from app.api.routes_clips import _with_style
from app.core.config import Settings
from app.services import compilations

router = APIRouter(prefix="/compilations", tags=["compilations"])


class CompilationCreate(BaseModel):
    pieces: list[dict]
    style_template_id: str | None = None


@router.post("", status_code=201)
def create_compilation_route(
    body: CompilationCreate,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    clip = compilations.create_compilation(
        engine,
        body.pieces,
        style_template_id=body.style_template_id,
        settings=settings,
    )
    return _with_style(engine, clip)


@router.get("")
def list_compilations_route(engine: Engine = Depends(get_engine_dep)) -> list[dict]:
    return [_with_style(engine, clip) for clip in compilations.list_compilations(engine)]
