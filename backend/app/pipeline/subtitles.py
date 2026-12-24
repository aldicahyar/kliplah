"""Subtitle lines and the .ass file burned into the final clip.

ASS uses PlayRes 1080x1920, so every size and margin in shared/caption_presets.json is a real
pixel on the output frame and maps 1:1 to the browser preview (scaled).
"""
import json
import re
from functools import lru_cache
from pathlib import Path

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.core.models import SubtitleLine, Word
from app.pipeline.words import join_words, wrap_text

CONNECTORS = {"dan", "tapi", "karena", "yang", "jadi"}
LINE_BREAK_PUNCT = (".", "?", "!", ",")
EPS = 1e-6
ORIGINAL_FONT_SCALE = 0.72
_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


@lru_cache
def _load(path: str) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def load_presets(path: Path | None = None) -> dict:
    return _load(str(path or REPO_DIR / "shared" / "caption_presets.json"))


def group_lines(words: list[Word], clip_start: float, clip_end: float, max_words: int = 4,
                gap: float = 0.4, language: str | None = None) -> list[SubtitleLine]:
    inside = [Word(w=w.w, start=max(0.0, round(w.start - clip_start, 3)),
                   end=round(min(w.end, clip_end) - clip_start, 3), approx=w.approx, prob=w.prob)
              for w in words if w.end > clip_start + EPS and w.start < clip_end - EPS]
    lines: list[SubtitleLine] = []
    cur: list[Word] = []

    def flush():
        if cur:
            lines.append(SubtitleLine(id=len(lines) + 1, start=cur[0].start, end=cur[-1].end,
                                      text=join_words([x.w for x in cur], language), words=list(cur)))
            cur.clear()

    for w in inside:
        if cur and (w.start - cur[-1].end > gap or (len(cur) >= 2 and w.w.lower().strip(".,?!") in CONNECTORS)):
            flush()
        cur.append(w)
        if len(cur) >= max_words or w.w.endswith(LINE_BREAK_PUNCT):
            flush()
    flush()
    return lines


def sanitize_ass_text(s: str) -> str:
    return s.replace("{", "").replace("}", "").replace("\\", "/").replace("\r", " ").replace("\n", " ")


def ass_color_alpha(hex_rgb: str, opacity: float = 1.0) -> str:
    h = hex_rgb.lstrip("#").upper()
    alpha = max(0, min(255, round((1.0 - float(opacity)) * 255)))
    return f"&H{alpha:02X}{h[4:6]}{h[2:4]}{h[0:2]}"


def ass_color(hex_rgb: str) -> str:
    return ass_color_alpha(hex_rgb, 1.0)


def validate_hex(value: object, field: str) -> str:
    if not isinstance(value, str) or not _HEX_COLOR_RE.match(value):
        raise AppError("VALIDATION", f"Warna '{field}' harus format #RRGGBB.")
    return value


def fmt_num(value: float, decimals: int = 3) -> str:
    """Format a number for an ASS tag without trailing zeros or a negative zero."""
    rounded = round(float(value), decimals) + 0.0
    s = f"{rounded:.{decimals}f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def ass_timestamp(sec: float) -> str:
    cs = max(0, round(sec * 100))
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, c = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{c:02d}"


_ts = ass_timestamp


def _wrap(text: str, max_chars: int) -> str:
    return wrap_text(text, max_chars, sep="\\N")


def ass_header(width: int = 1080, height: int = 1920) -> list[str]:
    return [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, "
        "Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
        "MarginL, MarginR, MarginV, Encoding",
    ]


def ass_events_header() -> list[str]:
    return ["", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]


def format_ass_style(
    name: str,
    font: str,
    size: int,
    primary_ass: str,
    outline_ass: str,
    outline_width: int,
    align: int,
    margin_v: int,
    *,
    bold: int = 0,
    border_style: int = 1,
    back_ass: str = "&H00000000",
    shadow: int = 0,
) -> str:
    return (
        f"Style: {name},{font},{size},{primary_ass},{primary_ass},{outline_ass},{back_ass},{bold},0,0,0,"
        f"100,100,0,0,{border_style},{outline_width},{shadow},{align},60,60,{margin_v},1"
    )


def _style(name: str, font: str, size: int, color: str, outline: str, width: int, align: int, margin_v: int) -> str:
    return format_ass_style(name, font, size, ass_color(color), ass_color(outline), width, align, margin_v)


def subtitle_dialogue_lines(
    lines: list[SubtitleLine],
    *,
    sub_size: int,
    highlight_color: str | None,
    prefix: str = "",
    word_glue: str = " ",
    layer: int = 0,
    explicit_rows: list[list[str]] | None = None,
    orig_prefix: str | None = None,
    primary_color: str | None = None,
) -> list[str]:
    events: list[str] = []
    orig_size = max(1, round(sub_size * ORIGINAL_FONT_SCALE))
    hl_ass = ass_color(highlight_color) if highlight_color else None
    reset_tag = f"\\1c{ass_color(primary_color)}&" if primary_color else "\\r"
    for line in lines:
        orig_text = sanitize_ass_text(line.original).strip() if line.original else ""
        joined_explicit = (
            "\\N".join(word_glue.join(row) for row in explicit_rows)
            if explicit_rows is not None
            else sanitize_ass_text(line.text)
        )
        if orig_text:
            if orig_prefix is not None:
                events.append(
                    f"Dialogue: {layer},{_ts(line.start)},{_ts(line.end)},Sub,,0,0,0,,"
                    f"{orig_prefix}{{\\fs{orig_size}}}{orig_text}"
                )
                events.append(
                    f"Dialogue: {layer},{_ts(line.start)},{_ts(line.end)},Sub,,0,0,0,,"
                    f"{prefix}{joined_explicit}"
                )
            else:
                body = f"{prefix}{{\\fs{orig_size}}}{orig_text}{{\\r}}\\N{joined_explicit}"
                events.append(f"Dialogue: {layer},{_ts(line.start)},{_ts(line.end)},Sub,,0,0,0,,{body}")
            continue
        if not hl_ass or line.edited or not line.words:
            events.append(
                f"Dialogue: {layer},{_ts(line.start)},{_ts(line.end)},Sub,,0,0,0,,{prefix}{joined_explicit}"
            )
            continue
        if explicit_rows is not None:
            for i, w in enumerate(line.words):
                end = line.words[i + 1].start if i + 1 < len(line.words) else line.end
                flat_idx = 0
                row_strs: list[str] = []
                for row in explicit_rows:
                    parts: list[str] = []
                    for tok in row:
                        parts.append(f"{{\\1c{hl_ass}&}}{tok}{{{reset_tag}}}" if flat_idx == i else tok)
                        flat_idx += 1
                    row_strs.append(word_glue.join(parts))
                events.append(
                    f"Dialogue: {layer},{_ts(w.start)},{_ts(end)},Sub,,0,0,0,,{prefix}{'\\N'.join(row_strs)}"
                )
            continue
        toks = [sanitize_ass_text(w.w) for w in line.words]
        for i, w in enumerate(line.words):
            end = line.words[i + 1].start if i + 1 < len(line.words) else line.end
            shown = word_glue.join(
                f"{{\\c{hl_ass}&}}{t}{{\\r}}" if j == i else t for j, t in enumerate(toks)
            )
            events.append(f"Dialogue: {layer},{_ts(w.start)},{_ts(end)},Sub,,0,0,0,,{prefix}{shown}")
    return events


def build_ass(lines: list[SubtitleLine], hook: str, hook_duration: float, preset_name: str, presets: dict) -> str:
    font = presets["font"]["family"]
    hk, p = presets["hook"], presets["presets"][preset_name]
    out = [
        *ass_header(presets["canvas"]["width"], presets["canvas"]["height"]),
        _style("Hook", font, hk["size"], hk["color"], hk["outline"], hk["outline_width"], 8, hk["margin_top"]),
        _style("Sub", font, p["size"], p["color"], p["outline"], p["outline_width"], 2, p["margin_bottom"]),
        *ass_events_header(),
    ]
    hook_text = sanitize_ass_text(hook).strip()
    if hook_text:
        out.append(f"Dialogue: 1,{_ts(0)},{_ts(hook_duration)},Hook,,0,0,0,,{_wrap(hook_text, hk['max_chars_per_line'])}")

    out.extend(subtitle_dialogue_lines(lines, sub_size=p["size"], highlight_color=p.get("highlight")))
    return "\n".join(out) + "\n"
