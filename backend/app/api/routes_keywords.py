"""Keyword suggestions for the texts of a clip (V25a). Marks are saved with the clip itself, never here."""
from dataclasses import asdict

from fastapi import APIRouter, Depends
from sqlalchemy import Engine

from app.api.deps import get_engine_dep, get_keyword_jobs_dep, get_settings_dep
from app.api.schemas import ERROR_RESPONSES
from app.api.schemas_keywords import KeywordAiOut, KeywordSuggestionOut, KeywordTextsIn
from app.core.config import Settings
from app.domain.keyword_rules import TextLine
from app.services import keyword_jobs, keywords
from app.services.keyword_jobs import KeywordJobs

router = APIRouter(prefix="/clips/{clip_id}/keywords", tags=["keywords"], responses=ERROR_RESPONSES)


def _text_lines(body: KeywordTextsIn) -> list[TextLine]:
    return [TextLine(line.id, line.text, line.language) for line in body.lines]


@router.post("/suggest", response_model=KeywordSuggestionOut, summary="Usulkan kata kunci tanpa AI, tanpa menyimpan")
def suggest(clip_id: str, body: KeywordTextsIn, engine: Engine = Depends(get_engine_dep)):
    lines = _text_lines(body)
    found = keywords.suggest_keywords(engine, clip_id, lines, body.hook_text)
    return {
        "lines": [{"id": line.id, "text": line.text, "marks": found.lines.get(line.id, [])} for line in lines],
        "hook_marks": found.title,
    }


def _ai_out(engine: Engine, settings: Settings, jobs: KeywordJobs, clip_id: str) -> dict:
    status, result = keyword_jobs.search_state(jobs, engine, settings, clip_id)
    return {**asdict(status), "result": result and result.model_dump(exclude={"version"})}


@router.post("/ai", status_code=202, response_model=KeywordAiOut, summary="Cari kata kunci dengan AI di latar")
def start_ai(
    clip_id: str,
    body: KeywordTextsIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: KeywordJobs = Depends(get_keyword_jobs_dep),
):
    keyword_jobs.start_search(jobs, engine, settings, clip_id, _text_lines(body), body.hook_text)
    return _ai_out(engine, settings, jobs, clip_id)


@router.get("/ai", response_model=KeywordAiOut, summary="Kemajuan dan hasil pencarian kata kunci dengan AI")
def get_ai(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: KeywordJobs = Depends(get_keyword_jobs_dep),
):
    return _ai_out(engine, settings, jobs, clip_id)


@router.delete(
    "/ai", response_model=KeywordAiOut, summary="Batalkan pencarian kata kunci, atau buang hasilnya bila sudah selesai")
def cancel_ai(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: KeywordJobs = Depends(get_keyword_jobs_dep),
):
    keyword_jobs.cancel_search(jobs, engine, settings, clip_id)
    return _ai_out(engine, settings, jobs, clip_id)
