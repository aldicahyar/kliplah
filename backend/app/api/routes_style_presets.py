"""User-created look preset routes (`/api/style-presets`)."""
from dataclasses import asdict

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, model_validator
from sqlalchemy import Engine

from app.api.deps import get_engine_dep
from app.api.schemas import ERROR_RESPONSES, UserStylePresetOut, UserStylePresetsOut
from app.services import user_style_presets

router = APIRouter(prefix="/style-presets", tags=["style-presets"], responses=ERROR_RESPONSES)


class UserStylePresetCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    style: dict


class UserStylePresetUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    style: dict | None = None

    @model_validator(mode="after")
    def _require_real_change(self) -> "UserStylePresetUpdate":
        if not self.model_fields_set:
            raise ValueError("minimal satu dari name atau style wajib diisi")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("name tidak boleh null")
        if "style" in self.model_fields_set and self.style is None:
            raise ValueError("style tidak boleh null")
        return self


@router.get("", response_model=UserStylePresetsOut, summary="Daftar preset gaya buatan sendiri")
def list_user_style_presets(engine: Engine = Depends(get_engine_dep)) -> dict:
    presets = [asdict(preset) for preset in user_style_presets.list_presets(engine)]
    return {"presets": presets}


@router.post("", status_code=201, response_model=UserStylePresetOut, summary="Simpan preset gaya buatan sendiri")
def create_user_style_preset(
    body: UserStylePresetCreate,
    engine: Engine = Depends(get_engine_dep),
) -> dict:
    return asdict(user_style_presets.create_preset(engine, body.name, body.style))


@router.patch("/{preset_id}", response_model=UserStylePresetOut, summary="Ubah nama atau isi preset gaya sendiri")
def update_user_style_preset(
    preset_id: str,
    body: UserStylePresetUpdate,
    engine: Engine = Depends(get_engine_dep),
) -> dict:
    return asdict(user_style_presets.update_preset(engine, preset_id, name=body.name, style=body.style))


@router.delete("/{preset_id}", status_code=204, summary="Hapus preset gaya buatan sendiri")
def delete_user_style_preset(preset_id: str, engine: Engine = Depends(get_engine_dep)) -> Response:
    user_style_presets.delete_preset(engine, preset_id)
    return Response(status_code=204)
