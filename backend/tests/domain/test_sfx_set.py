"""The bundled sound effects and their catalogue belong together (V17a Task 3)."""
import hashlib
import json

from app.domain.audio_mix import TABLE
from app.domain.sfx_set import SFX_DIR, SFX_SET_PATH, load_sfx_set, sfx_path

MAX_TOTAL_BYTES = 5 * 1024 * 1024


def test_catalog_matches_folder():
    assert {e.file for e in load_sfx_set()} == {p.name for p in SFX_DIR.glob("*.flac")}
    ids = [e.id for e in load_sfx_set()]
    assert ids and len(ids) == len(set(ids))


def test_catalog_sha256():
    for entry in json.loads(SFX_SET_PATH.read_text(encoding="utf-8")):
        assert hashlib.sha256((SFX_DIR / entry["file"]).read_bytes()).hexdigest() == entry["sha256"], entry["id"]


def test_auto_sounds_exist():
    assert all(sfx_path(sound_id) is not None for sound_id in TABLE["auto"]["sounds"].values())


def test_catalog_under_5_mb():
    assert sum(p.stat().st_size for p in SFX_DIR.glob("*.flac")) <= MAX_TOTAL_BYTES


def test_every_entry_has_license_and_source():
    licenses = (SFX_DIR / "LICENSES.txt").read_text(encoding="utf-8")
    for e in load_sfx_set():
        assert e.label and e.author and e.source_url and e.license == "CC0-1.0" and e.duration_sec > 0
        assert e.file in licenses


def test_unknown_sound_has_no_path():
    assert sfx_path("tidak-ada") is None and sfx_path("../emoji_set") is None
