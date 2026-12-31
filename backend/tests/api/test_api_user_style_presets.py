from fastapi.testclient import TestClient

from app.api.main import create_app
from app.core.config import Settings
from app.domain.style import deep_merge, default_style


def _client(tmp_path) -> TestClient:
    return TestClient(create_app(Settings(_env_file=None, data_dir=tmp_path)))


def test_crud_flow(tmp_path):
    with _client(tmp_path) as client:
        assert client.get("/api/style-presets").json() == {"presets": []}

        style = deep_merge(default_style(), {"subtitle": {"color": "#FF0000"}, "background": {"type": "solid"}})
        created = client.post("/api/style-presets", json={"name": "Gaya Kanal", "style": style})
        assert created.status_code == 201
        body = created.json()
        assert body["name"] == "Gaya Kanal"
        assert body["problem"] is None
        assert "background" not in body["style"]
        assert body["style"]["subtitle"]["color"] == "#FF0000"
        preset_id = body["id"]

        renamed = client.patch(f"/api/style-presets/{preset_id}", json={"name": "Kanal Baru"})
        assert renamed.status_code == 200
        assert renamed.json()["name"] == "Kanal Baru"
        assert renamed.json()["style"] == body["style"]

        next_style = deep_merge(default_style(), {"subtitle": {"color": "#00FF00"}})
        updated = client.patch(f"/api/style-presets/{preset_id}", json={"style": next_style})
        assert updated.status_code == 200
        assert updated.json()["name"] == "Kanal Baru"
        assert updated.json()["style"]["subtitle"]["color"] == "#00FF00"

        deleted = client.delete(f"/api/style-presets/{preset_id}")
        assert deleted.status_code == 204
        assert client.get("/api/style-presets").json() == {"presets": []}


def test_patch_needs_a_real_change(tmp_path):
    with _client(tmp_path) as client:
        created = client.post("/api/style-presets", json={"name": "A", "style": default_style()}).json()
        pid = created["id"]
        for payload in ({}, {"name": None}, {"style": None}, {"name": "A", "style": None}):
            res = client.patch(f"/api/style-presets/{pid}", json=payload)
            assert res.status_code == 422, payload
            assert res.json()["error"]["code"] == "VALIDATION", payload


def test_bodies_reject_bad_shapes(tmp_path):
    with _client(tmp_path) as client:
        for payload in (
            {"name": "A", "style": default_style(), "asing": 1},
            {"name": 123, "style": default_style()},
            {"name": "A", "style": []},
        ):
            res = client.post("/api/style-presets", json=payload)
            assert res.status_code == 422, payload
            assert res.json()["error"]["code"] == "VALIDATION", payload


def test_errors_have_envelope(tmp_path):
    with _client(tmp_path) as client:
        assert client.post("/api/style-presets", json={"name": "Kanal", "style": default_style()}).status_code == 201

        clash = client.post("/api/style-presets", json={"name": "kanal", "style": default_style()})
        assert clash.status_code == 409
        assert clash.json()["error"]["code"] == "INVALID_STATE"

        incomplete = client.post("/api/style-presets", json={"name": "Kosong", "style": {}})
        assert incomplete.status_code == 422
        assert incomplete.json()["error"]["code"] == "VALIDATION"
        assert incomplete.json()["error"]["message"].startswith("Gaya klip belum lengkap.")

        missing_patch = client.patch("/api/style-presets/tidak-ada", json={"name": "Baru"})
        assert missing_patch.status_code == 404
        assert missing_patch.json()["error"]["code"] == "NOT_FOUND"

        missing_delete = client.delete("/api/style-presets/tidak-ada")
        assert missing_delete.status_code == 404
        assert missing_delete.json()["error"]["code"] == "NOT_FOUND"


def test_built_in_and_templates_are_separate(tmp_path):
    with _client(tmp_path) as client:
        assert client.post("/api/style-presets", json={"name": "Milikku", "style": default_style()}).status_code == 201
        builtins = client.get("/api/system/style-presets").json()["presets"]
        assert len(builtins) == 27
        templates = client.get("/api/style-templates").json()
        assert all(t["name"] != "Milikku" for t in templates)


def test_operations_have_summaries(tmp_path):
    with _client(tmp_path) as client:
        paths = client.get("/openapi.json").json()["paths"]
        assert paths["/api/style-presets"]["get"].get("summary")
        assert paths["/api/style-presets"]["post"].get("summary")
        assert paths["/api/style-presets/{preset_id}"]["patch"].get("summary")
        assert paths["/api/style-presets/{preset_id}"]["delete"].get("summary")
