"""Parameters of the split screen layout (V25b): two or three people cut out of one source picture.

The limits live in ``shared/people_split.json``, which the editor reads too.
"""
import json
from typing import Annotated, Any

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_serializer, model_validator

from app.core.config import REPO_DIR
from app.domain.person_name import validate_split_name_fields
from app.domain.timeline import strict_num

_TABLE = json.loads((REPO_DIR / "shared" / "people_split.json").read_text(encoding="utf-8"))

MIN_PEOPLE: int = _TABLE["min_people"]
MAX_PEOPLE: int = _TABLE["max_people"]
ZOOM_MIN, ZOOM_MAX = (float(limit) for limit in _TABLE["zoom"])

Fraction = Annotated[float, BeforeValidator(strict_num), Field(ge=0.0, le=1.0)]


class _SplitModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class SplitPerson(_SplitModel):
    """Middle of one cut-out, as a share of the source's width and height, plus optional label name."""

    x: Fraction
    y: Fraction
    zoom: Annotated[float, BeforeValidator(strict_num), Field(ge=ZOOM_MIN, le=ZOOM_MAX)] = ZOOM_MIN
    name: str = ""
    role: str = ""

    @model_validator(mode="after")
    def _check_name(self) -> "SplitPerson":
        self.name, self.role = validate_split_name_fields(self.name, self.role)
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler: Any) -> dict[str, Any]:
        data = handler(self)
        if not data.get("name"):
            data.pop("name", None)
        if not data.get("role"):
            data.pop("role", None)
        return data


class PeopleSplitParams(_SplitModel):
    people: Annotated[list[SplitPerson], Field(min_length=MIN_PEOPLE, max_length=MAX_PEOPLE)]
