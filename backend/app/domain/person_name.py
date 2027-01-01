"""Person names attached to layout segments and split screen people, plus carry_names (V25c)."""
import copy
import json
from typing import Any

from pydantic import BaseModel, ConfigDict, StrictStr, field_validator, model_validator
from pydantic_core import PydanticCustomError

from app.core.config import REPO_DIR

_NAME_TABLE: dict[str, Any] = json.loads((REPO_DIR / "shared" / "title_panel.json").read_text(encoding="utf-8"))["name"]
MAX_NAME_CHARS: int = int(_NAME_TABLE["max_name"])
MAX_ROLE_CHARS: int = int(_NAME_TABLE["max_role"])
MIN_NAME_GAP_S = 0.2
_TIME_EPS_S = 1e-6


def clean_person_text(raw: str) -> str:
    """Collapse surrounding whitespace and line breaks into single spaces."""
    return " ".join(raw.split())


def validate_split_name_fields(name: str, role: str) -> tuple[str, str]:
    """Validate optional ``name`` and ``role`` stored on a split-screen person."""
    cleaned_name = clean_person_text(name)
    cleaned_role = clean_person_text(role)
    if len(cleaned_name) > MAX_NAME_CHARS:
        raise PydanticCustomError("name_too_long", "Nama orang paling panjang {limit} huruf.", {"limit": MAX_NAME_CHARS})
    if len(cleaned_role) > MAX_ROLE_CHARS:
        raise PydanticCustomError("role_too_long", "Peran paling panjang {limit} huruf.", {"limit": MAX_ROLE_CHARS})
    if cleaned_role and not cleaned_name:
        raise PydanticCustomError("role_without_name", "Isi nama dulu.")
    return cleaned_name, cleaned_role


class PersonName(BaseModel):
    """Name and optional role attached to one non-split layout segment."""

    model_config = ConfigDict(extra="forbid")

    name: StrictStr
    role: StrictStr = ""

    @field_validator("name", "role", mode="before")
    @classmethod
    def _clean_whitespace(cls, value: object) -> object:
        return clean_person_text(value) if isinstance(value, str) else value

    @model_validator(mode="after")
    def _check_lengths(self) -> "PersonName":
        if not self.name:
            raise PydanticCustomError("name_empty", "Isi nama dulu.")
        if len(self.name) > MAX_NAME_CHARS:
            raise PydanticCustomError("name_too_long", "Nama orang paling panjang {limit} huruf.", {"limit": MAX_NAME_CHARS})
        if len(self.role) > MAX_ROLE_CHARS:
            raise PydanticCustomError("role_too_long", "Peran paling panjang {limit} huruf.", {"limit": MAX_ROLE_CHARS})
        return self


def clip_has_names(segments: list | None) -> bool:
    """Return True when any segment (or person in a ``people_split`` segment) carries a name."""
    for seg in segments or []:
        if not isinstance(seg, dict):
            continue
        if seg.get("layout") == "people_split":
            people = (seg.get("params") or {}).get("people") or []
            if any(isinstance(p, dict) and isinstance(p.get("name"), str) and p["name"].strip() for p in people):
                return True
        else:
            person = seg.get("person")
            if isinstance(person, dict) and isinstance(person.get("name"), str) and person["name"].strip():
                return True
    return False


def _named_spans(old: list[dict]) -> list[tuple[float, float, dict]]:
    spans: list[tuple[float, float, dict]] = []
    for seg in old:
        if not isinstance(seg, dict) or seg.get("layout") == "people_split":
            continue
        person = seg.get("person")
        if isinstance(person, dict) and isinstance(person.get("name"), str) and person["name"].strip():
            spans.append((float(seg["start"]), float(seg["end"]), copy.deepcopy(person)))
    return spans


def _snap_boundary(segments: list[dict], time_s: float) -> float:
    """Snap ``time_s`` to an existing segment edge closer than ``MIN_NAME_GAP_S``."""
    rounded = round(time_s, 3) + 0.0
    for seg in segments:
        start, end = float(seg["start"]), float(seg["end"])
        if start < rounded < end:
            before, after = rounded - start, end - rounded
            if min(before, after) < MIN_NAME_GAP_S - _TIME_EPS_S:
                return start if before <= after else end
            break
    return rounded


def _apply_name_span(segments: list[dict], span_start: float, span_end: float, person: dict) -> list[dict]:
    lo_edge = _snap_boundary(segments, span_start)
    hi_edge = _snap_boundary(segments, span_end)
    if hi_edge - lo_edge < MIN_NAME_GAP_S - _TIME_EPS_S:
        return segments
    out: list[dict] = []
    for seg in segments:
        s_start, s_end = float(seg["start"]), float(seg["end"])
        lo, hi = max(s_start, lo_edge), min(s_end, hi_edge)
        if hi - lo <= _TIME_EPS_S:
            out.append(seg)
            continue
        if lo > s_start + _TIME_EPS_S:
            out.append({**copy.deepcopy(seg), "end": lo})
        middle = {**copy.deepcopy(seg), "start": lo, "end": hi, "person": copy.deepcopy(person), "user_override": True}
        if lo > s_start + _TIME_EPS_S:
            middle.pop("transition", None)
        out.append(middle)
        if hi < s_end - _TIME_EPS_S:
            right = {**copy.deepcopy(seg), "start": hi}
            right.pop("transition", None)
            out.append(right)
    return out


def carry_names(old: list[dict], new: list[dict]) -> list[dict]:
    """Split ``new`` at named non-split segment edges from ``old`` and copy their ``person`` onto those parts."""
    spans = _named_spans(old)
    if not spans:
        return new
    out = copy.deepcopy(new)
    for start, end, person in spans:
        out = _apply_name_span(out, start, end, person)
    return out
