"""Compilation domain: validation constants and ``validate_pieces``.

A compilation is a Clip with ``kind="compilation"`` and ``project_id=None`` that
stitches pieces from one or more ready projects into a single 9:16 output.
"""
from app.core.errors import AppError
from app.domain.timeline import Piece

MIN_PIECES: int = 2
MAX_PIECES: int = 5
MIN_PIECE_SEC: float = 1.0


def validate_pieces(pieces: list[dict]) -> list[Piece]:
    """Validate a raw list of piece dicts and return ``Piece`` objects.

    Raises ``AppError("VALIDATION", ...)`` for:
    - count outside [MIN_PIECES, MAX_PIECES]
    - any piece with empty ``project_id``
    - any piece whose duration < MIN_PIECE_SEC
    - any piece with start >= end (delegated to Piece validator)
    """
    if not isinstance(pieces, list) or len(pieces) < MIN_PIECES:
        raise AppError(
            "VALIDATION",
            f"Kompilasi harus punya {MIN_PIECES}–{MAX_PIECES} potongan "
            f"(diterima: {len(pieces) if isinstance(pieces, list) else 0}).",
            status=422,
        )
    if len(pieces) > MAX_PIECES:
        raise AppError(
            "VALIDATION",
            f"Kompilasi boleh punya maksimal {MAX_PIECES} potongan (diterima: {len(pieces)}).",
            status=422,
        )
    result: list[Piece] = []
    for i, raw in enumerate(pieces):
        pid = raw.get("project_id", "")
        if not pid:
            raise AppError(
                "VALIDATION",
                f"Potongan ke-{i + 1} harus punya 'project_id' yang valid.",
                status=422,
            )
        try:
            piece = Piece.model_validate(raw)
        except Exception as exc:
            raise AppError(
                "VALIDATION",
                f"Potongan ke-{i + 1} tidak valid: {exc}",
                status=422,
            ) from exc
        dur = piece.end - piece.start
        if dur < MIN_PIECE_SEC:
            raise AppError(
                "VALIDATION",
                f"Potongan ke-{i + 1} terlalu pendek ({dur:.3f} s; minimal {MIN_PIECE_SEC} s).",
                status=422,
            )
        result.append(piece)
    return result
