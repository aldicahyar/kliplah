"""Subtitle lines a style preset cut out of one longer line (same ``split_group``).

A preset only changes the look, so its parts must not count as edited text: they are compared as the one line they
came from. ``frontend/src/editor/subtitleGroups.ts`` follows the same rules (``shared/subtitle_group_cases.json``).
"""
from collections.abc import Callable
from itertools import groupby
from typing import Any

_EPS = 1e-3


def _text_key(numbered: tuple[int, dict]) -> tuple[Any, ...]:
    index, line = numbered
    group = line.get("split_group")
    if group is None:
        return (None, index)
    animation = line.get("animation") or {}
    return (group, animation.get("mode"), animation.get("type"), line.get("source") or "whisper")


def _group_key(numbered: tuple[int, dict]) -> tuple[Any, ...]:
    return (*_text_key(numbered), numbered[1].get("color"))


def _grouped(lines: list[dict], key: Callable[[tuple[int, dict]], tuple[Any, ...]]) -> list[list[dict]]:
    return [[line for _, line in items] for _, items in groupby(enumerate(lines), key=key)]


def group_lines(lines: list[dict]) -> list[list[dict]]:
    """Neighbouring parts of the same split and color together; every other line on its own.

    Not used by the backend itself: it is the Python side of the shared cases for ``groupLines`` in the editor.
    """
    return _grouped(lines, _group_key)


def _text_groups(lines: list[dict]) -> list[list[dict]]:
    """Like ``group_lines`` for comparing text: a color given to one part does not take it out of its line."""
    return _grouped(lines, _text_key)


def join_group(group: list[dict]) -> dict:
    """The line a group was cut from (without its words and marks: those are still of the first part)."""
    # Every part of a preset split repeats the original of the whole line.
    originals = [original for original, _ in groupby(line.get("text_original") or "" for line in group) if original]
    return {
        **group[0],
        "end": group[-1]["end"],
        "text": " ".join(" ".join(line["text"] for line in group).split()),
        "text_original": " ".join(originals) or None,
        "edited": any(line.get("edited", False) for line in group),
    }


def _content(group: list[dict]) -> tuple[Any, ...]:
    """What counts as an edit of the text; marks and color (V25a) are only a look."""
    line = join_group(group)
    animation = line.get("animation") or {}
    return (
        round(line["start"], 3), round(line["end"], 3), line["text"], line["text_original"],
        line.get("source") or "whisper", line.get("speaker_emoji"), animation.get("mode"), animation.get("type"),
    )


def keep_edited_flags(new: list[dict], old: list[dict]) -> list[dict]:
    """Copies of ``new`` where lines that are only split or joined differently keep the flag they had in ``old``."""
    old_flags = {_content(group): join_group(group)["edited"] for group in _text_groups(old)}
    return [
        {**line, "edited": old_flags.get(_content(group), line.get("edited", False))}
        for group in _text_groups(new)
        for line in group
    ]


def same_joined_lines(a: list[dict], b: list[dict]) -> bool:
    """True when two subtitle lists differ at most in how presets split them."""
    return [_content(group) for group in _text_groups(a)] == [_content(group) for group in _text_groups(b)]


def mark_split_groups(lines: list[dict], longer: list[dict], first_group: int) -> list[dict]:
    """Copies of ``lines`` where parts of the same line in ``longer`` share a ``split_group``.

    Used when lines are rebuilt from the transcript with the word limit of a preset, so that a later preset can
    still join them.
    """
    out = [dict(line) for line in lines]
    for offset, whole in enumerate(longer):
        parts = [
            line for line in out
            if line["start"] >= whole["start"] - _EPS and line["end"] <= whole["end"] + _EPS
        ]
        if len(parts) > 1:
            for part in parts:
                part["split_group"] = first_group + offset
    return out
