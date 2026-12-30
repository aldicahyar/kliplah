"""The card designs of V23, by the ids in ``shared/bumper.json``."""
from app.pipeline.ass_cover import hides
from app.pipeline.bumper_scenes import collage, people, photos
from app.pipeline.bumper_scenes.types import CardInput, CardScene, PicturePlace, SceneBuilder

_BUILDERS: tuple[SceneBuilder, ...] = (
    photos.foto_penuh, photos.zoom_wajah, photos.dua_warna, photos.majalah, photos.lingkar_sorot, photos.kotak_pesan,
    people.stiker_orang, people.teks_belakang, people.part_dua,
    collage.belah_dua, collage.tiga_momen, collage.polaroid, collage.kutipan, collage.tonton_lengkap,
    collage.kumpulan_momen, collage.polos_warna, collage.polos_buram,
)
SCENES: dict[str, SceneBuilder] = {builder.__name__: builder for builder in _BUILDERS}


def build_scene(inp: CardInput) -> CardScene:
    return SCENES[inp.preset.id](inp)


def text_covers_face(scene: CardScene) -> bool:
    return scene.text_rect is not None and any(hides(scene.text_rect, face) for face in scene.faces)


def picture_places(scene: CardScene, count: int) -> tuple[PicturePlace, ...]:
    """Where each of the ``count`` chosen pictures is shown; one that is only a blurred backdrop cannot be moved."""
    found = {layer.source.index: layer.source for layer in (*scene.layers, *scene.front_layers) if layer.source}
    return tuple(found.get(i, PicturePlace(i, 0.5, 0.5, can_move_x=False, can_move_y=False)) for i in range(count))
