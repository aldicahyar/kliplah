from __future__ import annotations

from app.core.models import Word
from app.services.focus_topics import focus_topics, lang_base


def _w(spec: list[tuple[float, str]]) -> list[Word]:
    words: list[Word] = []
    for t, text in spec:
        for i, token in enumerate(text.split()):
            start = t + 0.1 * i
            words.append(Word(w=token, start=start, end=start + 0.1))
    words.sort(key=lambda word: word.start)
    return words


def test_focus_topics_spreads_over_segments():
    # 4 potongan (durasi 1199 s): tiap potongan punya satu bigram yang muncul 3x
    spec = []
    for base, phrase in [(10, "minyak tanah"), (310, "bumi datar"), (610, "sign language"), (910, "rumah sakit")]:
        spec += [(base, f"yang {phrase} dan"), (base + 20, f"itu {phrase} sih"), (base + 40, f"ya {phrase}")]
    spec.append((1199, "yang"))
    assert focus_topics(_w(spec)) == ["Minyak tanah", "Bumi datar", "Sign language", "Rumah sakit"]


def test_focus_topics_prefers_repeated_bigram_over_single_word():
    spec = [(1, "gravitasi gravitasi gravitasi gravitasi"), (5, "bumi datar"), (9, "bumi datar"), (100, "yang")]
    assert focus_topics(_w(spec)) == ["Bumi datar"]


def test_focus_topics_never_returns_stopwords():
    assert focus_topics(_w([(t, "yang dan saya betul musik") for t in range(0, 600, 10)])) == []


def test_focus_topics_ignores_caption_markers():
    spec = [(t, "[Musik] [Tepuk tangan] [Musik]") for t in range(0, 300, 5)] + [(52, "kopi susu"), (62, "kopi susu")]
    assert focus_topics(_w(spec)) == ["Kopi susu"]


def test_focus_topics_short_video_single_segment():
    assert focus_topics(_w([(1, "kopi susu"), (3, "kopi susu"), (5, "yang")])) == ["Kopi susu"]


def test_focus_topics_caps_at_six_and_sorted_by_time():
    words = ["alfa", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet"]
    spec = []
    for i, w in enumerate(words):  # 10 bigram, masing-masing 3x, tersebar di 3600 s
        base = i * 350
        spec += [(base + k * 10, f"{w} kata{w}") for k in range(3)]
    spec.append((3600, "yang"))
    out = focus_topics(_w(spec))
    assert 1 <= len(out) <= 6
    firsts = [next(t for t, s in spec if s.lower().startswith(o.split()[0].lower())) for o in out]
    assert firsts == sorted(firsts)


def test_focus_topics_korean_bigram():
    spec = [(1, "김치 찌개"), (5, "김치 찌개"), (9, "김치 찌개"), (100, "yang")]
    assert focus_topics(_w(spec)) == ["김치 찌개"]


def test_focus_topics_empty():
    assert focus_topics([]) == []


def test_lang_base():
    assert lang_base("en-US") == "en" and lang_base("ID") == "id" and lang_base(None) is None and lang_base("") is None
