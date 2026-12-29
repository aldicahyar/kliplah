from fastapi.testclient import TestClient

from app.api.main import create_app
from app.core.config import Settings
from app.domain.source_label_presets import load_source_label_presets
from app.domain.style_presets import load_presets

PATH = "/api/system/style-presets"
LABEL_PATH = "/api/system/source-label-presets"


def test_style_presets_endpoint_returns_twenty_two_in_order(tmp_path):
    with TestClient(create_app(Settings(_env_file=None, data_dir=tmp_path))) as client:
        res = client.get(PATH)
    assert res.status_code == 200
    presets = res.json()["presets"]
    assert len(presets) == 22
    assert presets == [p.model_dump() for p in load_presets()]


def test_openapi_has_style_presets_summary(tmp_path):
    operation = create_app(Settings(_env_file=None, data_dir=tmp_path)).openapi()["paths"][PATH]["get"]
    assert operation["summary"] == "Daftar preset gaya bawaan"


def test_source_label_presets_endpoint(tmp_path):
    app = create_app(Settings(_env_file=None, data_dir=tmp_path))
    with TestClient(app) as client:
        res = client.get(LABEL_PATH)
    assert res.status_code == 200
    assert res.json()["presets"] == [p.model_dump() for p in load_source_label_presets()]
    assert app.openapi()["paths"][LABEL_PATH]["get"]["summary"] == "Daftar preset label sumber"
