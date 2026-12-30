"""Whether everything an intro or outro points at still exists (V23)."""
from sqlmodel import Session

from app.db.tables import Asset
from app.domain.bumper import Bumpers, CardBumper, TeaserBumper, VideoBumper
from app.domain.cover import FrameBase
from app.services._common import err, is_uploaded_image
from app.services.clip_sound import check_audio_refs

_LENGTH_TOLERANCE_S = 0.05
NOT_FOR_COMPILATIONS = "Bumper hanya bisa dipasang di klip dari satu project."
OTHER_PROJECT = "Gambar dan cuplikan bumper harus dari project klip ini."


def _check_card(session: Session, project_id: str, card: CardBumper) -> None:
    for base in card.pictures:
        if isinstance(base, FrameBase):
            if base.project_id != project_id:
                raise err("VALIDATION", OTHER_PROJECT)
        elif not is_uploaded_image(session, base.asset_id):
            raise err("VALIDATION", "Gambar sampul tidak ditemukan; unggah ulang.")
    if card.sound is not None:
        check_audio_refs(session, {"music": None, "sfx": [card.sound.model_dump()]})


def _check_video(session: Session, video: VideoBumper) -> None:
    asset = session.get(Asset, video.asset_id)
    if asset is None or asset.type != "video" or asset.duration_sec is None:
        raise err("VALIDATION", "Video bumper tidak ditemukan; unggah ulang.")
    if video.trim_start + video.duration > asset.duration_sec + _LENGTH_TOLERANCE_S:
        raise err("VALIDATION", "Potongan video melewati panjang videonya.")


def check_bumper_refs(session: Session, clip_project_id: str | None, bumpers: Bumpers) -> None:
    """Hidden uploads stay valid for clips that use them."""
    specs = [spec for spec in (bumpers.intro, bumpers.outro) if spec is not None]
    if specs and clip_project_id is None:
        raise err("VALIDATION", NOT_FOR_COMPILATIONS)
    for spec in specs:
        if isinstance(spec, CardBumper):
            _check_card(session, clip_project_id, spec)
        elif isinstance(spec, VideoBumper):
            _check_video(session, spec)
        elif isinstance(spec, TeaserBumper) and spec.project_id != clip_project_id:
            raise err("VALIDATION", OTHER_PROJECT)
