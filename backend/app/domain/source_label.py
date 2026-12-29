"""Source of a project's video: which name to show and the label and credit texts made from it (V21).

What the user typed is stored apart from what was found automatically, so clearing it always brings the
automatic name back. The numbers and prefixes live in ``shared/source_label.json``.
"""
from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, Protocol, get_args
from urllib.parse import urlparse

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.style import deep_merge, effective_style, style_diff
from app.domain.timeline import Piece, remap_output_items

SourcePlatform = Literal["youtube", "tiktok", "instagram", "lainnya"]
SourceOrigin = Literal["manual", "youtube", "file", "none"]

SOURCE_LABEL_PATH = REPO_DIR / "shared" / "source_label.json"
TABLE: dict = json.loads(SOURCE_LABEL_PATH.read_text(encoding="utf-8"))
MAX_NAME_CHARS: int = TABLE["max_name_chars"]
_PLATFORMS: dict[str, dict] = {row["id"]: row for row in TABLE["platforms"]}
_OTHER: SourcePlatform = "lainnya"

# Where video downloaders write the page link and the uploader, most trustworthy first.
_LINK_TAGS = ("purl", "comment", "source", "url")
_NAME_TAGS = ("uploader", "channel", "artist", "author")


class SourceFields(Protocol):
    """The project columns a source is made of."""

    source_type: str
    channel: str | None
    source_platform: str | None
    source_name: str | None
    file_source_platform: str | None
    file_source_name: str | None


class ClipSourceFlags(Protocol):
    source_label_on: bool
    source_credit_on: bool


@dataclass(frozen=True)
class SourceInfo:
    platform: SourcePlatform | None
    name: str | None
    origin: SourceOrigin
    auto_platform: SourcePlatform | None
    auto_name: str | None
    suggestion: str | None  # a name found in the file without a link that proves where it came from
    overridden: bool
    label_text: str
    credit_text: str


def clean_name(raw: str) -> str:
    """Collapse whitespace and line breaks; the length is left alone."""
    return " ".join(raw.split())


def _cut_name(raw: str | None) -> str | None:
    """An automatic name, cut to the limit instead of refused."""
    return clean_name(raw or "")[:MAX_NAME_CHARS].rstrip() or None


def _automatic(fields: SourceFields) -> tuple[SourcePlatform | None, str | None, SourceOrigin]:
    if fields.source_type == "youtube":
        name = _cut_name(fields.channel)
        return "youtube", name, "youtube" if name else "none"
    platform = _known_platform(fields.file_source_platform)
    name = _cut_name(fields.file_source_name) if platform else None
    return platform, name, "file" if name else "none"


def _known_platform(value: str | None) -> SourcePlatform | None:
    return next((platform for platform in get_args(SourcePlatform) if platform == value), None)


def source_info(fields: SourceFields) -> SourceInfo:
    auto_platform, auto_name, auto_origin = _automatic(fields)
    typed_name = _cut_name(fields.source_name)
    typed_platform = _known_platform(fields.source_platform)
    name = typed_name or auto_name
    platform = typed_platform or auto_platform or (_OTHER if name else None)
    row = _PLATFORMS[platform or _OTHER]
    return SourceInfo(
        platform=platform,
        name=name,
        origin="manual" if typed_name else auto_origin,
        auto_platform=auto_platform,
        auto_name=auto_name,
        suggestion=None if name else _cut_name(fields.file_source_name),
        overridden=bool(typed_name or typed_platform),
        label_text=f"{row['label_prefix']}{name}" if name else "",
        credit_text=f"{row['credit_prefix']}{name}" if name else "",
    )


def source_override(
    raw_platform: str | None, raw_name: str | None, fields: SourceFields
) -> tuple[str | None, str | None]:
    """Validate a correction; whatever equals the automatic value is not a correction and becomes ``None``."""
    if raw_platform is not None and raw_platform not in _PLATFORMS:
        raise AppError("VALIDATION", f"Platform sumber harus salah satu dari: {', '.join(_PLATFORMS)}.")
    name = clean_name(raw_name or "") or None
    if name and len(name) > MAX_NAME_CHARS:
        raise AppError("VALIDATION", f"Nama sumber paling panjang {MAX_NAME_CHARS} huruf.")
    auto_platform, auto_name, _ = _automatic(fields)
    # Without an automatic platform the menu starts on "Lainnya", so choosing that again changes nothing.
    platform = None if raw_platform == (auto_platform or _OTHER) else raw_platform
    return (platform, None if name == auto_name else name)


def _platform_of_link(value: str) -> SourcePlatform | None:
    link = value.strip()
    if any(ch.isspace() for ch in link):
        return None  # a description that happens to mention a link says nothing about the origin
    try:
        parsed = urlparse(link)
        host = parsed.hostname or ""
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https"):
        return None
    for platform in get_args(SourcePlatform):
        if any(host == known or host.endswith(f".{known}") for known in _PLATFORMS[platform]["hosts"]):
            return platform
    return None


def source_from_tags(tags: Mapping[str, object]) -> tuple[SourcePlatform | None, str | None]:
    """Platform and uploader name found in the format tags of a media file."""
    texts = {key.lower(): value for key, value in tags.items() if isinstance(value, str)}
    platform = next((p for tag in _LINK_TAGS if (p := _platform_of_link(texts.get(tag, "")))), None)
    name = next((n for tag in _NAME_TAGS if (n := _cut_name(texts.get(tag)))), None)
    return platform, name


def without_source_label(style: dict | None) -> dict | None:
    """``style`` as far as it shows in a video whose label is not drawn."""
    return {key: value for key, value in style.items() if key != "source_label"} if style else style


def remap_label_window(base_style: dict, override: dict, old: list[Piece], new: list[Piece]) -> dict:
    """``override`` with a custom label window moved along with its footage after a trim.

    When that footage is gone the label shows all along, so a credit never disappears unnoticed.
    """
    if (override.get("source_label") or {}).get("timing") != "custom":
        return override
    label = effective_style(base_style, override)["source_label"]
    moved = remap_output_items([{"start": label["start"], "end": label["end"]}], old, new)
    window = {"timing": "custom", **moved[0]} if moved else {"timing": "full", "start": None, "end": None}
    base = effective_style(base_style, {})
    return style_diff(base, effective_style(base, deep_merge(override, {"source_label": window})))


def clip_label_text(clip: ClipSourceFlags, project: SourceFields | None) -> str:
    """Text of the label drawn on ``clip``; empty when it is off or there is nothing to name."""
    return source_info(project).label_text if clip.source_label_on and project is not None else ""


def clip_credit_text(clip: ClipSourceFlags, project: SourceFields | None) -> str:
    return source_info(project).credit_text if clip.source_credit_on and project is not None else ""
