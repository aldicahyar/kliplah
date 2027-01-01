"""V25c: person names on layout segments and split screen people, plus carry_names."""
import json

import pytest
from pydantic import ValidationError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.layouts import LayoutSegment, split_segments_at_pieces, validate_layout_params
from app.domain.person_name import PersonName, carry_names, clip_has_names
from app.domain.timeline import Piece


def _seg(
    start: float,
    end: float,
    layout: str = "fit_blur",
    *,
    person: dict | None = None,
    params: dict | None = None,
    transition: dict | None = None,
    piece_index: int = 0,
    user_override: bool = False,
) -> dict:
    out: dict = {
        "start": start,
        "end": end,
        "layout": layout,
        "params": {} if params is None else params,
        "piece_index": piece_index,
        "user_override": user_override,
    }
    if person is not None:
        out["person"] = person
    if transition is not None:
        out["transition"] = transition
    return out


def test_title_panel_table_matches_spec_6_2() -> None:
    table = json.loads((REPO_DIR / "shared" / "title_panel.json").read_text(encoding="utf-8"))
    assert table["layout"] == {
        "max_rows": 3,
        "max_height_pct": 30,
        "side_margin_px": 40,
        "pad_top_px": 8,
        "pad_bottom_px": 36,
        "torn_depth_px": 36,
        "slant_depth_px": 44,
    }
    assert table["name"] == {
        "max_name": 40,
        "max_role": 60,
        "role_size_ratio": 0.724,
        "row_step_ratio": 0.684,
        "margin_pct": 5,
        "gap_px": 16,
    }
    ids = [look["id"] for look in table["looks"]]
    assert ids == [
        "krem-merah", "kertas-sobek", "hitam-oranye", "biru-siaran", "kuning-komik",
        "stabilo", "dua-pita", "label-tempel", "koran", "hitam-lime",
    ]
    assert table["torn_points"][0][0] == 0.0 and table["torn_points"][-1][0] == 1.0
    assert min(pt[1] for pt in table["torn_points"]) == 0.0
    assert max(pt[1] for pt in table["torn_points"]) == 1.0


def test_person_name_cleans_whitespace_and_rejects_bad_values() -> None:
    parsed = PersonName(name="  Budi\n Santoso  ", role="  Dokter\t anak  ")
    assert parsed.model_dump() == {"name": "Budi Santoso", "role": "Dokter anak"}
    assert PersonName(name="Rina").model_dump() == {"name": "Rina", "role": ""}

    for bad in (
        {"name": ""},
        {"name": "   \n "},
        {"name": "a" * 41},
        {"name": "Budi", "role": "b" * 61},
        {"name": "Budi", "extra": "x"},
    ):
        with pytest.raises(ValidationError):
            PersonName.model_validate(bad)


def test_unnamed_segment_is_stored_as_before() -> None:
    dumped = LayoutSegment(start=0, end=1, layout="fit_blur").model_dump()
    assert "person" not in dumped
    named = LayoutSegment(start=0, end=1, layout="fit_blur", person=PersonName(name="Budi")).model_dump()
    assert named["person"] == {"name": "Budi", "role": ""}


def test_split_person_omits_empty_names_and_rejects_role_without_name() -> None:
    plain = validate_layout_params("people_split", {"people": [{"x": 0.2, "y": 0.5}, {"x": 0.8, "y": 0.5}]})
    assert all("name" not in p and "role" not in p for p in plain["people"])

    named = validate_layout_params(
        "people_split",
        {"people": [{"x": 0.2, "y": 0.5, "name": "  Budi  ", "role": " Host "}, {"x": 0.8, "y": 0.5, "name": "Rina"}]},
    )
    assert named["people"][0]["name"] == "Budi" and named["people"][0]["role"] == "Host"
    assert named["people"][1]["name"] == "Rina" and "role" not in named["people"][1]

    with pytest.raises(AppError) as exc:
        validate_layout_params(
            "people_split",
            {"people": [{"x": 0.2, "y": 0.5, "role": "Host"}, {"x": 0.8, "y": 0.5}]},
        )
    assert exc.value.status == 422

    with pytest.raises(AppError) as exc_len:
        validate_layout_params(
            "people_split",
            {"people": [{"x": 0.2, "y": 0.5, "name": "x" * 41}, {"x": 0.8, "y": 0.5}]},
        )
    assert exc_len.value.status == 422


def test_names_survive_a_whole_clip_layout() -> None:
    old = [_seg(0, 4, "face_crop", person={"name": "Budi"}), _seg(4, 9, "fit_blur")]
    out = carry_names(old, [_seg(0, 9, "fit_blur")])
    assert [(s["start"], s["end"], s["layout"], s.get("person")) for s in out] == [
        (0, 4, "fit_blur", {"name": "Budi"}),
        (4, 9, "fit_blur", None),
    ]
    assert out[0]["user_override"] is True
    assert "transition" not in out[1]


def test_carry_names_snaps_near_boundaries_and_drops_transition_on_right_split() -> None:
    tr = {"type": "dip_black", "duration": 0.3}
    old = [_seg(0.15, 3.85, "face_crop", person={"name": "Rina", "role": "Tamu"})]
    new = [_seg(0.0, 4.0, "fit_blur", transition=tr), _seg(4.0, 8.0, "fit_blur", transition=tr)]
    out = carry_names(old, new)
    assert len(out) == 2
    assert out[0]["person"] == {"name": "Rina", "role": "Tamu"}
    assert out[0]["transition"] == tr
    assert "person" not in out[1]

    mid = carry_names([_seg(2.0, 5.0, "face_crop", person={"name": "Ani"})], [_seg(0.0, 8.0, "fit_blur", transition=tr)])
    assert [(s["start"], s["end"], s.get("person"), "transition" in s) for s in mid] == [
        (0.0, 2.0, None, True),
        (2.0, 5.0, {"name": "Ani"}, False),
        (5.0, 8.0, None, False),
    ]


def test_carry_names_ignores_people_split_and_noop_without_names() -> None:
    split_old = [
        _seg(
            0, 5, "people_split",
            person={"name": "Lama"},
            params={"people": [{"x": 0.2, "y": 0.5, "name": "Budi"}, {"x": 0.8, "y": 0.5, "name": "Rina"}]},
        )
    ]
    new = [_seg(0, 5, "fit_blur")]
    assert carry_names(split_old, new) is new
    assert carry_names([_seg(0, 5, "face_crop")], new) is new


def test_clip_has_names_checks_segments_and_split_people() -> None:
    assert clip_has_names([_seg(0, 5, "fit_blur")]) is False
    assert clip_has_names([_seg(0, 5, "fit_blur", person={"name": "Budi", "role": ""})]) is True
    assert clip_has_names([
        _seg(0, 5, "people_split", params={"people": [{"x": 0.2, "y": 0.5}, {"x": 0.8, "y": 0.5, "name": "Rina"}]})
    ]) is True
    # A stray segment-level name on people_split is ignored while splitting.
    assert clip_has_names([
        _seg(
            0, 5, "people_split",
            person={"name": "Lama"},
            params={"people": [{"x": 0.2, "y": 0.5}, {"x": 0.8, "y": 0.5}]},
        )
    ]) is False


def test_cutting_at_piece_boundary_keeps_person_name() -> None:
    segs = [_seg(0.0, 10.0, "face_crop", person={"name": "Budi", "role": "Host"})]
    pieces = [Piece(project_id="a", start=0.0, end=4.0), Piece(project_id="a", start=10.0, end=16.0)]
    first, second = split_segments_at_pieces(segs, pieces)
    assert first["person"] == {"name": "Budi", "role": "Host"}
    assert second["person"] == {"name": "Budi", "role": "Host"}
    assert first["person"] is not second["person"]
