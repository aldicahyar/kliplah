"""Small readers for ASS output shared by the V19b render tests."""
import re


def style_fields(ass_text: str, name: str) -> list[str]:
    line = next(ln for ln in ass_text.splitlines() if ln.startswith(f"Style: {name},"))
    return line[len("Style: ") :].split(",")


def dialogues(ass_text: str, style_name: str) -> list[list[str]]:
    """Return the ten comma-separated fields of every event using ``style_name``."""
    rows = [ln.split(",", 9) for ln in ass_text.splitlines() if ln.startswith("Dialogue: ")]
    return [row for row in rows if row[3] == style_name]


def seconds(timestamp: str) -> float:
    hours, minutes, secs = timestamp.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(secs)


def events_at(ass_text: str, style_name: str, t: float) -> list[list[str]]:
    return [row for row in dialogues(ass_text, style_name) if seconds(row[1]) <= t < seconds(row[2])]


def layer(row: list[str]) -> int:
    return int(row[0].removeprefix("Dialogue: "))


def position(row: list[str]) -> tuple[int, int]:
    match = re.search(r"\\(?:pos|move)\((-?\d+),(-?\d+)", row[9])
    assert match is not None, row[9]
    return int(match[1]), int(match[2])


def plain_text(row: list[str]) -> str:
    return re.sub(r"\{[^}]*\}", "", row[9])


_PLACEMENT_RE = re.compile(r"\\(pos|move)\(([^)]*)\)")


def play_res(ass_text: str) -> tuple[int, int]:
    """Return the canvas size declared in the script header."""
    size = {axis: int(value) for axis, value in re.findall(r"^PlayRes([XY]): (\d+)$", ass_text, re.MULTILINE)}
    return size["X"], size["Y"]


def positions(row: list[str]) -> list[tuple[int, int]]:
    """Return every point an event is placed at: one for ``\\pos``, start and end for ``\\move``."""
    points: list[tuple[int, int]] = []
    for _, args in _PLACEMENT_RE.findall(row[9]):
        numbers = [int(value) for value in args.split(",")]
        points.extend(zip(numbers[::2], numbers[1::2], strict=True))
    return points


def shift_positions(ass_text: str, dx: int, dy: int) -> str:
    """Return the script with every ``\\pos`` and ``\\move`` point moved by ``(dx, dy)``."""

    def shifted(match: re.Match[str]) -> str:
        numbers = [int(value) + (dy if i % 2 else dx) for i, value in enumerate(match[2].split(","))]
        return f"\\{match[1]}({','.join(map(str, numbers))})"

    return _PLACEMENT_RE.sub(shifted, ass_text)


def drawing_size(row: list[str]) -> tuple[int, int]:
    """Return the width and height of the ``\\p1`` drawing of an event."""
    match = re.search(r"\\p1[^}]*\}([^{]*)\{", row[9])
    assert match is not None, row[9]
    numbers = [int(token) for token in match[1].split() if token.lstrip("-").isdigit()]
    xs, ys = numbers[::2], numbers[1::2]
    return max(xs) - min(xs), max(ys) - min(ys)


def drawing_bounds(row: list[str]) -> tuple[float, float, float, float]:
    """Return ``(left, top, right, bottom)`` of a centered ``\\p1`` drawing on the canvas."""
    (cx, cy), (w, h) = position(row), drawing_size(row)
    return cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2


def row_count(row: list[str]) -> int:
    """Return how many explicit rows the text of an event has."""
    return plain_text(row).count("\\N") + 1
