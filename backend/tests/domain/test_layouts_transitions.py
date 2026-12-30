"""Tests for SegmentTransition serialization, split/merge, and remap rules (V15d Task 2)."""
import json

from app.core.config import REPO_DIR
from app.domain.clip_doc import ZoomEffect
from app.domain.layouts import (
    LayoutSegment,
    SegmentTransition,
    carry_transitions_by_time,
    normalize_layout_segments,
    remap_transitions,
    split_segments_at_pieces,
    strip_segment_effects,
)
from app.domain.timeline import Piece
from app.domain.video_effects import TRANSITION_TYPES, ZOOM_MOTIONS

SHARED_CASES = json.loads((REPO_DIR / "shared" / "transition_rule_cases.json").read_text(encoding="utf-8"))


def _seg(start, end, layout="fit_blur", piece_index=0, transition=None, color=None, user_override=False):
    d = {
        "start": start,
        "end": end,
        "layout": layout,
        "params": {},
        "piece_index": piece_index,
        "user_override": user_override,
    }
    if color is not None:
        d["color"] = color
    if transition is not None:
        d["transition"] = transition
    return d


def test_transition_serialized_only_when_set():
    plain = LayoutSegment(start=0.0, end=5.0, layout="fit_blur").model_dump()
    assert "transition" not in plain
    with_tr = LayoutSegment(
        start=5.0,
        end=10.0,
        layout="fit_blur",
        transition=SegmentTransition(type="dip_black", duration=0.4),
    ).model_dump()
    assert with_tr["transition"] == {"type": "dip_black", "duration": 0.4}


def test_first_segment_transition_dropped():
    segs = [
        _seg(0.0, 5.0, transition={"type": "dip_black", "duration": 0.4}),
        _seg(5.0, 10.0, transition={"type": "flash", "duration": 0.2}),
    ]
    norm = normalize_layout_segments(segs, 10.0)
    assert "transition" not in norm[0]
    assert norm[1]["transition"] == {"type": "flash", "duration": 0.2}

    pieces = [Piece(project_id="p1", start=0.0, end=10.0)]
    split = split_segments_at_pieces(segs, pieces)
    assert "transition" not in split[0]
    assert split[1]["transition"] == {"type": "flash", "duration": 0.2}


def test_split_at_pieces_keeps_transition_leftmost_only():
    segs = [
        _seg(0.0, 3.0),
        _seg(3.0, 10.0, transition={"type": "dip_white", "duration": 0.6}),
    ]
    pieces = [
        Piece(project_id="p1", start=0.0, end=6.0),
        Piece(project_id="p1", start=10.0, end=14.0),
    ]
    split = split_segments_at_pieces(segs, pieces)
    assert len(split) == 3
    assert "transition" not in split[0]
    assert split[1]["start"] == 3.0 and split[1]["end"] == 6.0
    assert split[1]["transition"] == {"type": "dip_white", "duration": 0.6}
    assert split[2]["start"] == 6.0 and split[2]["end"] == 10.0
    assert "transition" not in split[2]


def test_short_segment_merged_right_takes_short_transition():
    # Segment 1 is 0.1s (< 0.2s) on piece 1; segment 0 is on piece 0, segment 2 is on piece 1.
    # Merging short seg 1 prefers same-piece neighbor (seg 2, to the RIGHT).
    segs = [
        _seg(0.0, 4.0, layout="fit_blur"),
        _seg(4.0, 4.1, layout="face_crop", transition={"type": "dip_black", "duration": 0.4}),
        _seg(4.1, 8.0, layout="fit_blur", transition={"type": "flash", "duration": 0.2}),
    ]
    pieces = [
        Piece(project_id="p1", start=0.0, end=4.0),
        Piece(project_id="p1", start=10.0, end=14.0),
    ]
    split = split_segments_at_pieces(segs, pieces)
    assert len(split) == 2
    assert split[1]["start"] == 4.0 and split[1]["end"] == 8.0
    assert split[1]["transition"] == {"type": "dip_black", "duration": 0.4}


def test_short_segment_merged_left_drops_its_transition():
    # Segment 1 is 0.1s on piece 0; segment 0 is on piece 0, segment 2 is on piece 1.
    # Merging short seg 1 prefers same-piece neighbor (seg 0, to the LEFT).
    segs = [
        _seg(0.0, 3.9, layout="fit_blur"),
        _seg(3.9, 4.0, layout="face_crop", transition={"type": "dip_black", "duration": 0.4}),
        _seg(4.0, 8.0, layout="fit_blur", transition={"type": "flash", "duration": 0.2}),
    ]
    pieces = [
        Piece(project_id="p1", start=0.0, end=4.0),
        Piece(project_id="p1", start=10.0, end=14.0),
    ]
    split = split_segments_at_pieces(segs, pieces)
    assert len(split) == 2
    assert split[0]["start"] == 0.0 and split[0]["end"] == 4.0
    assert "transition" not in split[0]
    assert split[1]["transition"] == {"type": "flash", "duration": 0.2}


def test_overlap_cut_drops_later_transition():
    segs = [
        _seg(0.0, 5.0),
        _seg(4.0, 10.0, transition={"type": "dip_black", "duration": 0.4}),
    ]
    norm = normalize_layout_segments(segs, 10.0)
    assert len(norm) == 2
    assert norm[1]["start"] == 5.0
    assert "transition" not in norm[1]


def test_delete_middle_piece_drops_transition():
    old_p = [
        Piece(project_id="p1", start=0.0, end=4.0),
        Piece(project_id="p1", start=10.0, end=14.0),
        Piece(project_id="p1", start=20.0, end=24.0),
    ]
    old_segs = [
        _seg(0.0, 4.0, piece_index=0),
        _seg(4.0, 8.0, piece_index=1, transition={"type": "dip_black", "duration": 0.4}),
        _seg(8.0, 12.0, piece_index=2, transition={"type": "flash", "duration": 0.2}),
    ]
    new_p = [
        Piece(project_id="p1", start=0.0, end=4.0),
        Piece(project_id="p1", start=20.0, end=24.0),
    ]
    new_segs = [
        _seg(0.0, 4.0, piece_index=0),
        _seg(4.0, 8.0, piece_index=1),
    ]
    out = remap_transitions(old_segs, old_p, new_segs, new_p)
    assert "transition" not in out[0]
    assert "transition" not in out[1]


def test_trim_inner_edge_keeps_transition_shifted():
    # Spec 5.8 / Item 3: pieces [0, 5] + [10, 15] with transition at join 5.0.
    old_p = [
        Piece(project_id="p1", start=0.0, end=5.0),
        Piece(project_id="p1", start=10.0, end=15.0),
    ]
    old_segs = [
        _seg(0.0, 5.0, piece_index=0),
        _seg(5.0, 10.0, piece_index=1, transition={"type": "dip_white", "duration": 0.4}),
    ]

    # Case A: trim right inner edge of left piece ([0, 5] -> [0, 4]), join shifts 5.0 -> 4.0
    new_p_a = [
        Piece(project_id="p1", start=0.0, end=4.0),
        Piece(project_id="p1", start=10.0, end=15.0),
    ]
    new_segs_a = [
        _seg(0.0, 4.0, piece_index=0),
        _seg(4.0, 9.0, piece_index=1),
    ]
    out_a = remap_transitions(old_segs, old_p, new_segs_a, new_p_a)
    assert out_a[1]["start"] == 4.0
    assert out_a[1]["transition"] == {"type": "dip_white", "duration": 0.4}

    # Case B: trim left inner edge of right piece ([10, 15] -> [11, 15]), join stays at 5.0
    new_p_b = [
        Piece(project_id="p1", start=0.0, end=5.0),
        Piece(project_id="p1", start=11.0, end=15.0),
    ]
    new_segs_b = [
        _seg(0.0, 5.0, piece_index=0),
        _seg(5.0, 9.0, piece_index=1),
    ]
    out_b = remap_transitions(old_segs, old_p, new_segs_b, new_p_b)
    assert out_b[1]["start"] == 5.0
    assert out_b[1]["transition"] == {"type": "dip_white", "duration": 0.4}


def test_trim_outer_edge_keeps_transition_shifted():
    old_p = [
        Piece(project_id="p1", start=0.0, end=5.0),
        Piece(project_id="p1", start=10.0, end=15.0),
    ]
    old_segs = [
        _seg(0.0, 5.0, piece_index=0),
        _seg(5.0, 10.0, piece_index=1, transition={"type": "dip_white", "duration": 0.4}),
    ]
    new_p = [
        Piece(project_id="p1", start=1.5, end=5.0),
        Piece(project_id="p1", start=10.0, end=13.5),
    ]
    new_segs = [
        _seg(0.0, 3.5, piece_index=0),
        _seg(3.5, 7.0, piece_index=1),
    ]
    out = remap_transitions(old_segs, old_p, new_segs, new_p)
    assert out[1]["transition"] == {"type": "dip_white", "duration": 0.4}


def test_reorder_pieces_drops_changed_joins():
    old_p = [
        Piece(project_id="p1", start=0.0, end=4.0),
        Piece(project_id="p1", start=10.0, end=14.0),
        Piece(project_id="p1", start=20.0, end=24.0),
    ]
    old_segs = [
        _seg(0.0, 4.0, piece_index=0),
        _seg(4.0, 8.0, piece_index=1, transition={"type": "dip_black", "duration": 0.4}),
        _seg(8.0, 12.0, piece_index=2, transition={"type": "flash", "duration": 0.2}),
    ]
    # Reorder to [C, A, B]: C|A is new (no transition), A|B is preserved!
    new_p = [old_p[2], old_p[0], old_p[1]]
    new_segs = [
        _seg(0.0, 4.0, piece_index=0),
        _seg(4.0, 8.0, piece_index=1),
        _seg(8.0, 12.0, piece_index=2),
    ]
    out = remap_transitions(old_segs, old_p, new_segs, new_p)
    assert "transition" not in out[1]
    assert out[2]["transition"] == {"type": "dip_black", "duration": 0.4}


def test_carry_by_time_within_1ms():
    old = [
        _seg(0.0, 4.0),
        _seg(4.0, 8.0, transition={"type": "zoom_through", "duration": 0.4}),
    ]
    new_match = [_seg(0.0, 4.001), _seg(4.001, 8.0)]
    out = carry_transitions_by_time(old, new_match)
    assert out[1]["transition"] == {"type": "zoom_through", "duration": 0.4}

    new_miss = [_seg(0.0, 4.002), _seg(4.002, 8.0)]
    out_miss = carry_transitions_by_time(old, new_miss)
    assert "transition" not in out_miss[1]


def test_strip_segment_effects():
    segs = [
        _seg(
            0.0,
            4.0,
            color={"mode": "custom", "brightness": 10, "contrast": 0, "saturation": 0, "temperature": 0},
            transition={"type": "dip_black", "duration": 0.4},
        )
    ]
    stripped = strip_segment_effects(segs)
    assert "color" not in stripped[0]
    assert "transition" not in stripped[0]
    assert "color" in segs[0] and "transition" in segs[0]


def test_shared_transition_rules_whole_clip_and_restore_auto():
    wc = SHARED_CASES["whole_clip"]
    pieces = [Piece(project_id="p1", start=0.0, end=4.0), Piece(project_id="p1", start=10.0, end=16.0)]
    single = [_seg(0.0, wc["duration"], layout="fit_blur", user_override=True)]
    split = split_segments_at_pieces(single, pieces)
    carried = carry_transitions_by_time(wc["segments"], split)
    assert [s.get("transition") for s in carried] == wc["expected_transitions"]

    ra = SHARED_CASES["restore_auto"]
    stripped = strip_segment_effects(ra["auto_segments"])
    restored = carry_transitions_by_time(ra["current_segments"], stripped)
    assert all("color" not in s for s in restored)
    assert [s.get("transition") for s in restored] == ra["expected_transitions"]


def test_shared_transition_rules_split_merge_move_boundary():
    sp = SHARED_CASES["split"]
    split_pieces = [Piece(project_id="p1", start=0.0, end=sp["t"]), Piece(project_id="p1", start=10.0, end=13.0)]
    split_out = split_segments_at_pieces(sp["segments"], split_pieces)
    assert [s.get("transition") for s in split_out] == sp["expected_transitions"]

    mg = SHARED_CASES["merge"]
    idx = mg["merge_index"]
    merged_segs = [
        *mg["segments"][:idx],
        {**mg["segments"][idx], "end": mg["segments"][idx + 1]["end"]},
        *mg["segments"][idx + 2 :],
    ]
    mg_norm = normalize_layout_segments(merged_segs, 10.0)
    assert [s.get("transition") for s in mg_norm] == mg["expected_transitions"]

    mb = SHARED_CASES["move_boundary"]
    mv_idx = mb["index"]
    moved = [
        {**mb["segments"][mv_idx], "end": mb["new_end"]},
        {**mb["segments"][mv_idx + 1], "start": mb["new_end"]},
    ]
    mb_norm = normalize_layout_segments(moved, 10.0)
    assert mb_norm[mv_idx + 1]["start"] == mb["expected_start"]
    assert mb_norm[mv_idx + 1].get("transition") == mb["expected_transition"]


def test_overlapping_source_pieces_reorder_and_delete_drop_transition():
    tr = {"type": "dip_black", "duration": 0.4}
    # 1) A=[0,5], B=[3,8] with transition at A|B -> reordered [B, A]: must drop!
    old_p1 = [Piece(project_id="p1", start=0.0, end=5.0), Piece(project_id="p1", start=3.0, end=8.0)]
    old_s1 = [_seg(0.0, 5.0, piece_index=0), _seg(5.0, 10.0, piece_index=1, transition=tr)]
    new_s1 = [_seg(0.0, 5.0, piece_index=0), _seg(5.0, 10.0, piece_index=1)]
    out1 = remap_transitions(old_s1, old_p1, new_s1, [old_p1[1], old_p1[0]])
    assert "transition" not in out1[1]

    # 2) A=[0,5], B=[2,7], C=[20,25] with transition at B|C -> delete B -> [A, C]: must drop!
    old_p2 = [
        Piece(project_id="p1", start=0.0, end=5.0),
        Piece(project_id="p1", start=2.0, end=7.0),
        Piece(project_id="p1", start=20.0, end=25.0),
    ]
    old_s2 = [
        _seg(0.0, 5.0, piece_index=0),
        _seg(5.0, 10.0, piece_index=1),
        _seg(10.0, 15.0, piece_index=2, transition=tr),
    ]
    new_p2 = [old_p2[0], old_p2[2]]
    new_s2 = [_seg(0.0, 5.0, piece_index=0), _seg(5.0, 10.0, piece_index=1)]
    out2 = remap_transitions(old_s2, old_p2, new_s2, new_p2)
    assert "transition" not in out2[1]

    # 3) [A, B] -> [A, B, A, B]: 1-to-1 greedy preserves ONLY first A|B
    new_p3 = [old_p1[0], old_p1[1], old_p1[0], old_p1[1]]
    new_s3 = [
        _seg(0.0, 5.0, piece_index=0),
        _seg(5.0, 10.0, piece_index=1),
        _seg(10.0, 15.0, piece_index=2),
        _seg(15.0, 20.0, piece_index=3),
    ]
    out3 = remap_transitions(old_s1, old_p1, new_s3, new_p3)
    assert [s.get("transition") for s in out3] == [None, tr, None, None]


def test_join_between_intra_piece_and_boundary_keeps_transition():
    tr = {"type": "dip_white", "duration": 0.4}
    # Split [0, 10] into [0, 5] + [5, 10] at the exact join timestamp 5.0 -> transition stays!
    single_p = [Piece(project_id="p1", start=0.0, end=10.0)]
    split_p = [Piece(project_id="p1", start=0.0, end=5.0), Piece(project_id="p1", start=5.0, end=10.0)]
    intra_segs = [_seg(0.0, 5.0, piece_index=0), _seg(5.0, 10.0, piece_index=0, transition=tr)]
    bound_segs = [_seg(0.0, 5.0, piece_index=0), _seg(5.0, 10.0, piece_index=1)]

    split_out = remap_transitions(intra_segs, single_p, bound_segs, split_p)
    assert split_out[1].get("transition") == tr

    # Merge [0, 5] + [5, 10] back into [0, 10] at the same source timestamp 5.0 -> transition stays!
    bound_segs_tr = [_seg(0.0, 5.0, piece_index=0), _seg(5.0, 10.0, piece_index=1, transition=tr)]
    intra_segs_plain = [_seg(0.0, 5.0, piece_index=0), _seg(5.0, 10.0, piece_index=0)]
    merge_out = remap_transitions(bound_segs_tr, split_p, intra_segs_plain, single_p)
    assert merge_out[1].get("transition") == tr


def test_layouts_accepts_all_new_transitions():
    assert len(TRANSITION_TYPES) == 10
    assert len(ZOOM_MOTIONS) == 7
    for tr_type in TRANSITION_TYPES:
        seg = LayoutSegment(
            start=2.0,
            end=5.0,
            layout="fit_blur",
            transition=SegmentTransition(type=tr_type, duration=0.4),
        )
        assert seg.model_dump()["transition"] == {"type": tr_type, "duration": 0.4}
    for motion in ZOOM_MOTIONS:
        eff = ZoomEffect(
            id=f"z_{motion}",
            type="zoom",
            start=0.5,
            end=2.5,
            scale=1.3,
            x=0.5,
            y=0.5,
            motion=motion,
        )
        assert eff.model_dump()["motion"] == motion
