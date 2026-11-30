"""Task 12: Domain tests for compilation validation."""
import pytest

from app.core.errors import AppError
from app.domain.compilations import MIN_PIECES, MAX_PIECES, MIN_PIECE_SEC, validate_pieces


def _piece(start=0.0, end=10.0, project_id="proj-1"):
    return {"project_id": project_id, "start": start, "end": end}


# ---------- validate_pieces ----------

def test_validate_pieces_ok_two():
    ps = [_piece(0, 10, "p1"), _piece(5, 20, "p2")]
    result = validate_pieces(ps)
    assert len(result) == 2


def test_validate_pieces_ok_five():
    ps = [_piece(i, i + 5.0, f"p{i}") for i in range(5)]
    result = validate_pieces(ps)
    assert len(result) == 5


def test_validate_pieces_enforces_two_to_five_and_min_length():
    # Too few
    with pytest.raises(AppError) as e:
        validate_pieces([_piece()])
    assert e.value.code == "VALIDATION"

    # Too many
    with pytest.raises(AppError) as e:
        validate_pieces([_piece(i, i + 5.0, f"p{i}") for i in range(6)])
    assert e.value.code == "VALIDATION"

    # Too short (< MIN_PIECE_SEC)
    short_dur = MIN_PIECE_SEC - 0.001
    with pytest.raises(AppError) as e:
        validate_pieces([_piece(0, short_dur, "p1"), _piece(0, 10, "p2")])
    assert e.value.code == "VALIDATION"


def test_validate_pieces_requires_project_id():
    with pytest.raises(AppError) as e:
        validate_pieces([{"project_id": "", "start": 0, "end": 10}, _piece(0, 10, "p2")])
    assert e.value.code == "VALIDATION"


def test_validate_pieces_start_must_be_before_end():
    with pytest.raises(AppError) as e:
        validate_pieces([_piece(10, 5, "p1"), _piece(0, 10, "p2")])
    assert e.value.code == "VALIDATION"


def test_constants():
    assert MIN_PIECES == 2
    assert MAX_PIECES == 5
    assert MIN_PIECE_SEC == 1.0
