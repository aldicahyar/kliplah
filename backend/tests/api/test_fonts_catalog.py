import json
import struct
from pathlib import Path


def _read_ttf_ass_em_scale(ttf_path: Path) -> float:
    data = ttf_path.read_bytes()
    num_tables = struct.unpack(">H", data[4:6])[0]
    tables: dict[str, int] = {}
    for i in range(num_tables):
        off = 12 + i * 16
        tag, _, offset, _ = struct.unpack(">4sIII", data[off : off + 16])
        tables[tag.decode("latin1")] = offset
    head_off = tables["head"]
    upem = struct.unpack(">H", data[head_off + 18 : head_off + 20])[0]
    os2_off = tables["OS/2"]
    win_asc, win_desc = struct.unpack(">HH", data[os2_off + 74 : os2_off + 78])
    return upem / (win_asc + win_desc)


def test_fonts_json_ass_em_scale_matches_ttf_metrics():
    root = Path(__file__).resolve().parents[3]
    fonts = json.loads((root / "shared" / "fonts.json").read_text(encoding="utf-8"))
    assert len(fonts) > 0
    for font in fonts:
        assert "ass_em_scale" in font, f"Missing ass_em_scale for {font['family']}"
        expected = _read_ttf_ass_em_scale(root / "backend" / "assets" / "fonts" / font["file"])
        assert abs(float(font["ass_em_scale"]) - expected) <= 0.002


def test_api_system_fonts_includes_ass_em_scale(tmp_path):
    from fastapi.testclient import TestClient
    from app.api.main import create_app
    from app.core.config import Settings

    with TestClient(create_app(Settings(_env_file=None, data_dir=tmp_path))) as client:
        res = client.get("/api/system/fonts")
    assert res.status_code == 200
    fonts = res.json()["fonts"]
    assert len(fonts) > 0
    for font in fonts:
        assert isinstance(font.get("ass_em_scale"), float)
        assert 0.3 <= font["ass_em_scale"] <= 1.2
