"""Whether everything an intro or outro points at still exists (V23)."""
from sqlmodel import Session

from app.db.tables import Asset
from app.domain.bumper import Bumpers, BumperSound, CardBumper, TeaserBumper, VideoBumper
from app.domain.bumper_saved import SavedCard
from app.domain.cover import AssetBase, CoverBase, FrameBase
from app.services._common import err, is_uploaded_image
from app.services.clip_sound import check_audio_refs

_LENGTH_TOLERANCE_S = 0.05
NOT_FOR_COMPILATIONS = "Bumper hanya bisa dipasang di klip dari satu project."
OTHER_PROJECT = "Gambar dan cuplikan bumper harus dari project klip ini."


def _check_upload(session: Session, base: AssetBase) -> None:
    if not is_uploaded_image(session, base.asset_id):
        raise err("VALIDATION", "Gambar sampul tidak ditemukan; unggah ulang.")


def check_card_sound(session: Session, sound: BumperSound | None) -> None:
    if sound is not None:
        check_audio_refs(session, {"music": None, "sfx": [sound.model_dump()]})


def check_card_pictures(session: Session, project_id: str, pictures: list[CoverBase]) -> None:
    for base in pictures:
        if isinstance(base, FrameBase):
            if base.project_id != project_id:
                raise err("VALIDATION", OTHER_PROJECT)
        else:
            _check_upload(session, base)


def _check_card(session: Session, project_id: str, card: CardBumper) -> None:
    check_card_pictures(session, project_id, card.pictures)
    check_card_sound(session, card.sound)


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


def check_saved_refs(session: Session, saved: SavedCard | VideoBumper) -> None:
    """The same for the collection, which belongs to no project and has no moments of a clip."""
    if isinstance(saved, VideoBumper):
        _check_video(session, saved)
        return
    for base in saved.pictures:
        if base is not None:
            _check_upload(session, base)
    check_card_sound(session, saved.sound)
