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
