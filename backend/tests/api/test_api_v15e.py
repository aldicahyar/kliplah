"""API tests for V15e sticker keyframes and zoom pan validation."""
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip, Project
from app.domain.style import default_style
from tests.helpers import make_transcript


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c


@pytest.fixture
def clip_id(client, settings):
    eng = get_engine(settings)
    t = make_transcript(4, each=5.0)
    with Session(eng, expire_on_commit=False) as s:
        p = Project(status="ready", whisper_model="small", style=default_style(), duration_sec=t.duration)
        s.add(p)
        s.commit()
        c = Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=80,
            status="proposed",
            pieces=[{"project_id": p.id, "start": 0.0, "end": 10.0}],
            layout_segments=[
                {"start": 0.0, "end": 10.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": False}
            ],
            subtitles=[],
        )
        s.add(c)
        s.commit()
    tdir = settings.data_dir / "projects" / p.id / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    return c.id


def test_patch_sticker_keyframes_validation_and_round_trip(client, clip_id):
    valid_ov = {
        "id": "s1",
        "type": "sticker",
        "start": 1.0,
        "end": 4.0,
        "x": 0.5,
        "y": 0.5,
        "rotation": 0.0,
        "source": {"kind": "emoji", "emoji": "😀"},
        "style": {
            "size": 160,
            "opacity": 1.0,
            "keyframes": [
                {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 0.6, "opacity": 1.0, "ease": "linear"},
                {"t": 2.0, "x": 0.8, "y": 0.5, "scale": 1.4, "opacity": 0.5, "ease": "easeInOutSine"},
            ],
        },
    }
    r = client.patch(f"/api/clips/{clip_id}", json={"overlays": [valid_ov]})
    assert r.status_code == 200
    assert r.json()["overlays"][0]["style"]["keyframes"] == valid_ov["style"]["keyframes"]

    # Limit 21 -> 422
    too_many = {
        **valid_ov,
        "style": {
            **valid_ov["style"],
            "keyframes": [
                {"t": round(i * 0.1, 3), "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"}
                for i in range(21)
            ],
        },
    }
    r_lim = client.patch(f"/api/clips/{clip_id}", json={"overlays": [too_many]})
    assert r_lim.status_code == 422
    assert "Batas 20 keyframe per stiker." in r_lim.json()["error"]["message"]

    # Gap < 1 frame -> 422
    too_close = {
        **valid_ov,
        "style": {
            **valid_ov["style"],
            "keyframes": [
                {"t": 0.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
                {"t": 0.02, "x": 0.6, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
            ],
        },
    }
    r_gap = client.patch(f"/api/clips/{clip_id}", json={"overlays": [too_close]})
    assert r_gap.status_code == 422
    assert "Keyframe stiker tidak boleh berdekatan kurang dari satu bingkai." in r_gap.json()["error"]["message"]


def test_patch_zoom_pan_validation_and_round_trip(client, clip_id):
    valid_fx = [
        {
            "id": "z1",
            "type": "zoom",
            "start": 1.0,
            "end": 3.0,
            "scale": 1.3,
            "x": 0.3,
            "y": 0.5,
            "end_x": 0.7,
            "end_y": 0.5,
            "motion": "smooth",
        }
    ]
    r = client.patch(f"/api/clips/{clip_id}", json={"effects": valid_fx})
    assert r.status_code == 200
    assert r.json()["effects"] == valid_fx

    half_fx = [{k: v for k, v in valid_fx[0].items() if k != "end_y"}]
    r_half = client.patch(f"/api/clips/{clip_id}", json={"effects": half_fx})
    assert r_half.status_code == 422
    assert "Pusat akhir zoom harus berisi x dan y." in r_half.json()["error"]["message"]
