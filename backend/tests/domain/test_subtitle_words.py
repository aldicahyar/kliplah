from app.domain.subtitle_words import sync_line_words, tokenize_text, words_match_text


def _w(w: str, start: float, end: float, *, approx: bool = False) -> dict:
    return {"w": w, "start": start, "end": end, "prob": None, "approx": approx}


def test_sent_words_kept_when_valid():
    line = {
        "id": 0,
        "start": 0.0,
        "end": 1.0,
        "text": "halo semua",
        "edited": False,
        "words": [_w("lama", 0.1, 0.4), _w("juga", 0.5, 0.9)],
    }
    out = sync_line_words(line, old=None, language="id")
    assert [w["w"] for w in out["words"]] == ["halo", "semua"]
    assert [(w["start"], w["end"]) for w in out["words"]] == [(0.1, 0.4), (0.5, 0.9)]
    assert all(not w.get("approx", False) for w in out["words"])


def test_same_count_reuses_old_timing():
    old = {
        "id": 0,
        "start": 0.0,
        "end": 1.0,
        "text": "halo dunya",
        "edited": False,
        "words": [_w("halo", 0.0, 0.4), _w("dunya", 0.5, 1.0)],
    }
    line = {
        "id": 0,
        "start": 0.0,
        "end": 1.0,
        "text": "halo dunia",
        "edited": False,
        "words": [],
    }
    out = sync_line_words(line, old=old, language="id")
    assert [w["w"] for w in out["words"]] == ["halo", "dunia"]
    assert [(w["start"], w["end"]) for w in out["words"]] == [(0.0, 0.4), (0.5, 1.0)]
    assert out["edited"] is True
    assert all(not w.get("approx", False) for w in out["words"])


def test_different_count_spreads_approx():
    old = {
        "id": 0,
        "start": 0.0,
        "end": 1.2,
        "text": "halo dunia",
        "edited": False,
        "words": [_w("halo", 0.0, 0.5), _w("dunia", 0.6, 1.2)],
    }
    line = {
        "id": 0,
        "start": 0.0,
        "end": 1.2,
        "text": "satu dua tiga",
        "edited": False,
        "words": old["words"],
    }
    out = sync_line_words(line, old=old, language="id")
    assert [w["w"] for w in out["words"]] == ["satu", "dua", "tiga"]
    assert [(w["start"], w["end"]) for w in out["words"]] == [(0.0, 0.4), (0.4, 0.8), (0.8, 1.2)]
    assert all(w["approx"] is True for w in out["words"])
    assert out["edited"] is True


def test_time_only_clamps_words():
    old = {
        "id": 0,
        "start": 0.0,
        "end": 2.0,
        "text": "satu dua tiga",
        "edited": False,
        "words": [_w("satu", 0.0, 0.5), _w("dua", 0.6, 1.2), _w("tiga", 1.3, 2.0)],
    }
    line = {
        "id": 0,
        "start": 0.0,
        "end": 1.0,
        "text": "satu dua tiga",
        "edited": False,
        "words": old["words"],
    }
    out = sync_line_words(line, old=old, language="id")
    assert len(out["words"]) == 2
    assert out["words"][0]["w"] == "satu"
    assert out["words"][1]["w"] == "dua"
    assert out["words"][1]["end"] == 1.0
    assert out["edited"] is False


def test_time_only_all_words_cut_spreads():
    old = {
        "id": 0,
        "start": 0.0,
        "end": 2.0,
        "text": "satu dua",
        "edited": False,
        "words": [_w("satu", 0.0, 0.5), _w("dua", 1.5, 2.0)],
    }
    line = {
        "id": 0,
        "start": 1.25,
        "end": 1.29,
        "text": "satu dua",
        "edited": False,
        "words": old["words"],
    }
    out = sync_line_words(line, old=old, language="id")
    assert [(w["w"], w["start"], w["end"], w["approx"]) for w in out["words"]] == [
        ("satu", 1.25, 1.27, True),
        ("dua", 1.27, 1.29, True),
    ]


def test_no_space_language_tokens():
    assert tokenize_text("今日は", "ja") == ["今", "日", "は"]
    assert tokenize_text("今 日 は", "ja-JP") == ["今", "日", "は"]
    assert words_match_text([_w("今", 0.0, 0.3), _w("日", 0.3, 0.6), _w("は", 0.6, 0.9)], "今日は", "ja") is True


def test_new_line_without_old_is_edited():
    line = {
        "id": 5,
        "start": 0.0,
        "end": 1.0,
        "text": "baris baru",
        "edited": False,
        "words": [],
    }
    out = sync_line_words(line, old=None, language="id")
    assert out["edited"] is True
