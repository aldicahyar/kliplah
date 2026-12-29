"""V21: the credit line in the captions text file."""
import pytest
from sqlmodel import Session

from app.db.tables import Project
from app.services.clip_captions import captions_text, clip_captions_text

CAPTIONS = {"tiktok": {"title": "T", "caption": "Isi", "hashtags": ["#a", "#b"]}}
TIKTOK = "=== TIKTOK ===\nJudul: T\nIsi\n#a #b\n"


def test_without_a_credit_nothing_changes():
    empty = "Judul: \n\n\n"
    assert captions_text(CAPTIONS) == (
        f"{TIKTOK}\n=== INSTAGRAM REELS ===\n{empty}\n=== YOUTUBE SHORTS ===\n{empty}".rstrip("\n") + "\n" * 3)


def test_credit_sits_between_caption_and_hashtags():
    text = captions_text(CAPTIONS, "Sumber: Budi")
    assert text.startswith("=== TIKTOK ===\nJudul: T\nIsi\n\nSumber: Budi\n#a #b\n")
    assert "=== INSTAGRAM REELS ===\nJudul: \nSumber: Budi\n" in text
    assert text.count("Sumber: Budi") == 3


@pytest.mark.parametrize("on, expected", [(True, 3), (False, 0)])
def test_clip_captions_use_the_current_name(engine, make_clip, on, expected):
    clip = make_clip(captions=CAPTIONS, source_credit_on=on)
    with Session(engine) as s:
        project = s.get(Project, clip.project_id)
        project.source_name = "Budi"
        s.add(project)
        s.commit()
    assert clip_captions_text(engine, clip).count("Sumber: YouTube - Budi") == expected
