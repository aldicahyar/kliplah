"""The user's collection of intros and outros (`/api/bumper-presets`)."""
from dataclasses import asdict

from fastapi import APIRouter, Depends, Response
from sqlalchemy import Engine

from app.api.deps import get_engine_dep
from app.api.schemas import ERROR_RESPONSES
from app.api.schemas_bumper import BumperPresetCreate, BumperPresetOut, BumperPresetsOut, BumperPresetUpdate
from app.services import bumper_presets

router = APIRouter(prefix="/bumper-presets", tags=["bumper-presets"], responses=ERROR_RESPONSES)


@router.get("", response_model=BumperPresetsOut, summary="Daftar koleksi intro dan outro")
def list_bumper_presets(engine: Engine = Depends(get_engine_dep)):
    return {"presets": [asdict(saved) for saved in bumper_presets.list_saved(engine)]}


@router.post("", status_code=201, response_model=BumperPresetOut, summary="Simpan intro atau outro ke koleksi")
def create_bumper_preset(body: BumperPresetCreate, engine: Engine = Depends(get_engine_dep)):
    return asdict(bumper_presets.create_saved(engine, body.name, body.position, body.bumper))


@router.patch("/{preset_id}", response_model=BumperPresetOut, summary="Ubah nama atau isi bumper di koleksi")
def update_bumper_preset(preset_id: str, body: BumperPresetUpdate, engine: Engine = Depends(get_engine_dep)):
    return asdict(bumper_presets.update_saved(engine, preset_id, name=body.name, spec=body.bumper))


@router.delete("/{preset_id}", status_code=204, summary="Hapus bumper dari koleksi")
def delete_bumper_preset(preset_id: str, engine: Engine = Depends(get_engine_dep)) -> Response:
    bumper_presets.delete_saved(engine, preset_id)
    return Response(status_code=204)
