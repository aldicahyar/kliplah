"""V25c: tests for GET /api/projects/{project_id}/person-names."""
import logging

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Project


@pytest.fixture
def env(tmp_path):
    settings = Settings(_env_file=None, data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)
    with TestClient(create_app(settings)) as client:
        yield client, engine


def test_person_names_404_for_missing_project(env) -> None:
    client, _ = env
    resp = client.get("/api/projects/tidak-ada/person-names")
    assert resp.status_code == 404


def test_person_names_ranks_dedups_includes_split_caps_at_20_and_skips_corrupt(env, caplog) -> None:
    client, engine = env
    with Session(engine) as s:
        proj = Project(id="p-names", status="ready", source_language="id", target_language="id", style={})
        s.add(proj)
        s.commit()

        segs_a = [
            {"start": 0.0, "end": 2.0, "layout": "face_crop", "person": {"name": "Budi", "role": "Host"}},
            {"start": 2.0, "end": 4.0, "layout": "fit_blur", "person": {"name": "  Budi\n ", "role": "Host"}},
            {
                "start": 4.0,
                "end": 6.0,
                "layout": "people_split",
                "params": {
                    "people": [
                        {"x": 0.25, "y": 0.5, "name": "Rina", "role": "Tamu"},
                        {"x": 0.75, "y": 0.5, "name": "Budi", "role": "Host"},
                    ]
                },
            },
            "bukan-dict",
            {"start": 6.0, "end": 7.0, "layout": "face_crop", "person": {"name": 123}},
        ]
        segs_b = [
            {"start": 0.0, "end": 1.0, "layout": "fit_blur", "person": {"name": "Rina", "role": "Tamu"}},
            *[
                {"start": float(i), "end": float(i + 1), "layout": "fit_blur", "person": {"name": f"Orang {i:02d}"}}
                for i in range(1, 25)
            ],
        ]
        s.add(Clip(id="c1", project_id="p-names", origin="ai", rank=1, score=80, pieces=[], layout_segments=segs_a))
        s.add(Clip(id="c2", project_id="p-names", origin="ai", rank=2, score=70, pieces=[], layout_segments=segs_b))
        s.commit()

    with caplog.at_level(logging.WARNING):
        resp = client.get("/api/projects/p-names/person-names")
    assert resp.status_code == 200
    names = resp.json()["names"]
    assert len(names) == 20
    assert names[0] == {"name": "Budi", "role": "Host"}
    assert names[1] == {"name": "Rina", "role": "Tamu"}
    assert any("rusak" in rec.message for rec in caplog.records)
