"""Word marks (V25a) when a clip is saved or its lines are rebuilt; the rules are in ``app/domain/text_marks.py``."""
from sqlmodel import Session

from app.db.tables import Clip, Project
from app.domain.caption_language import CaptionLanguages, text_language, title_language
from app.domain.text_marks import carry_marks, check_marks_fit, normalize_marks, remark_for_language
from app.services._common import domain_errors


def clip_languages(session: Session, clip: Clip) -> CaptionLanguages:
    project = session.get(Project, clip.project_id) if clip.project_id else None
    return CaptionLanguages(project.source_language, project.target_language) if project else CaptionLanguages()


def check_line_marks(lines: list[dict], languages: CaptionLanguages) -> None:
    """Refuse marks on words a line does not have."""
    with domain_errors("subtitles"):
        for line in lines:
            language = text_language(line.get("source") or "whisper", languages)
            check_marks_fit(line["text"], line.get("marks") or [], language, f"baris {line['id']}")


def marks_for_new_lines(
    title: str, marks: list[dict], old_lines: list[dict], new_lines: list[dict], languages: CaptionLanguages
) -> list[dict]:
    """Marks of an unchanged ``title`` after the first subtitle line, and so maybe its language, changed.

    Without lines the language is unknown: the marks wait unchanged, so they fit again when the lines come back.
    """
    if not old_lines or not new_lines:
        return marks
    return remark_for_language(title, marks, title_language(old_lines, languages), title_language(new_lines, languages))


def next_hook_marks(before: dict, new: dict, patch: dict, languages: CaptionLanguages) -> list[dict]:
    """Title marks to store: the ones sent, or the old ones moved along with the title and its language."""
    old_title, title, old_marks = before["hook_text"], new["hook_text"], before["hook_marks"]
    kept = marks_for_new_lines(old_title, old_marks, before["subtitles"], new["subtitles"], languages)
    language = title_language(new["subtitles"], languages)
    if "hook_marks" in patch:
        with domain_errors("hook_marks"):
            marks = normalize_marks(patch["hook_marks"])
            # Waiting marks may be behind the words the title has now: only the ones added are checked.
            waiting = {mark["i"] for mark in kept} if title == old_title else set()
            check_marks_fit(title, [mark for mark in marks if mark["i"] not in waiting], language, "judul")
        return marks
    if title == old_title:
        return kept
    # A new title needs marks on words it has, also when there are no lines to tell its language.
    old_language = title_language(before["subtitles"], languages) if before["subtitles"] else language
    return carry_marks(old_title, title, remark_for_language(old_title, old_marks, old_language, language), language)
