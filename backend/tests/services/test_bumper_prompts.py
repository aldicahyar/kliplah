"""V23b: background work that writes the prompt for a video bumper."""
import shutil

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip
from app.domain.render_spec import bumper_dir
from app.providers.llm import LLMUnavailable
from app.services.bumper import preview_bumper
from app.services.bumper_prompts import stored_video_prompt, write_video_prompt
from app.services.cover_jobs import CoverJobs, start_job
from tests.bumper_world import card, install, read_clip
from tests.cover_world import FakeLLM, add_words, change_row


@pytest.fixture(autouse=True)
def world(monkeypatch, engine, settings):
    install(monkeypatch, engine, settings)
    add_words(engine)


def test_each_position_has_its_own_prompt_in_the_shape_of_the_clip(engine, settings):
    assert stored_video_prompt(read_clip(engine), settings, "intro") is None
    write_video_prompt(engine, settings, "c1", "intro", llm=FakeLLM({"scene": "Rice pours"}))
    write_video_prompt(engine, settings, "c1", "outro", llm=FakeLLM({"scene": "A calm field"}))
    for aspect in ("9:16", "1:1"):
        change_row(engine, aspect=aspect)
        clip = read_clip(engine)
        intro, outro = (stored_video_prompt(clip, settings, position) for position in ("intro", "outro"))
        assert intro.startswith("Rice pours. One continuous shot") and outro.startswith("A calm field. One")
        assert f"Aspect ratio {aspect}." in intro and f"Aspect ratio {aspect}." in outro


@pytest.mark.parametrize("replies", [(LLMUnavailable("mati"),), ({"scene": ""}, {"scene": ""})])
def test_ai_that_does_not_help(engine, settings, replies):
    with pytest.raises(AppError) as exc:
        write_video_prompt(engine, settings, "c1", "intro", llm=FakeLLM(*replies))
    assert exc.value.message == "Prompt video gagal dibuat. Coba lagi."


def test_a_clip_without_words(engine, settings):
    change_row(engine, subtitles=[])
    with pytest.raises(AppError) as exc:
        write_video_prompt(engine, settings, "c1", "intro", llm=FakeLLM())
    assert exc.value.message == "Klip ini belum punya teks untuk diolah AI."


def test_intro_and_outro_at_the_same_time(engine, settings, monkeypatch):
    waiting = []
    jobs = CoverJobs(runner=waiting.append)
    monkeypatch.setattr("app.services.cover_texts._client_for", lambda *_args: FakeLLM({"scene": "Rice pours"}))
    for position in ("intro", "outro"):
        start_job(jobs, engine, settings, "c1", f"{position}_video_prompt")
    assert len(waiting) == 2
    for work in reversed(waiting):
        work()
    clip = read_clip(engine)
    assert "first second" in stored_video_prompt(clip, settings, "intro")
    assert "slows down" in stored_video_prompt(clip, settings, "outro")
    assert jobs.status("intro_video_prompt", "c1").state == jobs.status("outro_video_prompt", "c1").state == "idle"


def test_a_clip_deleted_meanwhile_leaves_no_folder(engine, settings, monkeypatch):
    folder, waiting = bumper_dir(read_clip(engine), settings), []

    class Deleting(FakeLLM):
        def complete_json(self, prompt, schema):
            with Session(engine) as session:
                session.delete(session.get(Clip, "c1"))
                session.commit()
            shutil.rmtree(folder.parent, ignore_errors=True)
            return super().complete_json(prompt, schema)

    monkeypatch.setattr("app.services.cover_texts._client_for", lambda *_args: Deleting({"scene": "Rice pours"}))
    start_job(CoverJobs(runner=waiting.append), engine, settings, "c1", "intro_video_prompt")
    waiting.pop()()
    assert not folder.parent.exists()


def test_tidying_the_folder_keeps_the_prompts(engine, settings):
    write_video_prompt(engine, settings, "c1", "intro", llm=FakeLLM({"scene": "Rice pours"}))
    for n in range(8):
        preview_bumper(engine, settings, "c1", "intro", card(text=f"Teks {n}"))
    assert stored_video_prompt(read_clip(engine), settings, "intro") is not None
