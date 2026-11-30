"""Language-aware token joining and display-width line wrapping for CJK/Thai/Latin text."""
import unicodedata

NO_SPACE_LANGUAGES = frozenset({"ja", "zh", "th"})
_ZERO_WIDTH = frozenset({"\u200d", "\ufe0f", "\ufe0e"})
_BMP_EMOJI_POINTS = frozenset({0x231A, 0x231B, 0x23F0, 0x23F3, 0x25FD, 0x25FE, 0x2B50, 0x2B55})


def _base_language(language: str | None) -> str:
    return (language or "").strip().lower().replace("_", "-").split("-")[0]


def _is_wide_codepoint(cp: int) -> bool:
    return (
        # Hangul: Jamo, Compatibility Jamo, Jamo Ext-A, Syllables, Jamo Ext-B
        (0x1100 <= cp <= 0x11FF)
        or (0x3130 <= cp <= 0x318F)
        or (0xA960 <= cp <= 0xA97F)
        or (0xAC00 <= cp <= 0xD7AF)
        or (0xD7B0 <= cp <= 0xD7FF)
        # Kana: Hiragana, Katakana, Katakana Phonetic Ext, Halfwidth Katakana, Kana Ext/Supplement
        or (0x3040 <= cp <= 0x30FF)
        or (0x31F0 <= cp <= 0x31FF)
        or (0xFF65 <= cp <= 0xFF9F)
        or (0x1AFF0 <= cp <= 0x1B16F)
        # Han: CJK Unified Ideographs (+ Ext A..I) and Compatibility Ideographs (+ Supplement)
        or (0x3400 <= cp <= 0x4DBF)
        or (0x4E00 <= cp <= 0x9FFF)
        or (0xF900 <= cp <= 0xFAFF)
        or (0x20000 <= cp <= 0x2A6DF)
        or (0x2A700 <= cp <= 0x2EE5F)
        or (0x2F800 <= cp <= 0x2FA1F)
        or (0x30000 <= cp <= 0x323AF)
        # Emoji: Misc Symbols, Dingbats, Regional Indicators, Pictographs/Emoticons/Extended-A
        or (0x2600 <= cp <= 0x27BF)
        or (0x1F1E6 <= cp <= 0x1F1FF)
        or (0x1F300 <= cp <= 0x1FAFF)
        or (0x23E9 <= cp <= 0x23EC)
        or cp in _BMP_EMOJI_POINTS
    )


def char_width(ch: str) -> int:
    """Return display width units for a single character (0 for joiners/selectors/combining marks, 2 for CJK/emoji, else 1)."""
    if ch in _ZERO_WIDTH or unicodedata.category(ch) in ("Mn", "Me"):
        return 0
    return 2 if _is_wide_codepoint(ord(ch)) else 1


def text_width(text: str) -> int:
    """Return total display width units of ``text``."""
    return sum(char_width(ch) for ch in text)


def join_words(tokens: list[str], language: str | None = None) -> str:
    """Join word tokens with spaces for spaced languages and without spaces for ``NO_SPACE_LANGUAGES``."""
    cleaned = [t.strip() for t in tokens if t and t.strip()]
    glue = "" if _base_language(language) in NO_SPACE_LANGUAGES else " "
    return glue.join(cleaned)


def _cluster_units(token: str) -> list[tuple[str, int]]:
    """Group each character with immediately following zero-width joiners, variation selectors, and combining marks."""
    units: list[tuple[str, int]] = []
    for ch in token:
        w = char_width(ch)
        if w == 0 and units:
            prev_text, prev_w = units[-1]
            units[-1] = (prev_text + ch, prev_w)
        else:
            units.append((ch, w))
    return units


def wrap_text(text: str, max_width: int, *, sep: str = "\n") -> str:
    """Wrap ``text`` to ``max_width`` display units, breaking on spaces or hard-splitting wide/long tokens."""
    if max_width <= 0:
        raise ValueError("max_width must be positive")
    out: list[str] = []
    line = ""
    line_w = 0
    for word in text.split():
        w = text_width(word)
        if line and line_w + 1 + w <= max_width:
            line = f"{line} {word}"
            line_w += 1 + w
            continue
        if line:
            out.append(line)
            line = ""
            line_w = 0
        if w <= max_width:
            line = word
            line_w = w
            continue
        for unit, uw in _cluster_units(word):
            if line and line_w + uw > max_width:
                out.append(line)
                line = unit
                line_w = uw
            else:
                line += unit
                line_w += uw
    if line:
        out.append(line)
    return sep.join(out)
