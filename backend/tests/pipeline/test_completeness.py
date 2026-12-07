from app.core.models import Candidate, Sentence, Transcript, Word
from app.domain.ranges import RangeFile, SourceMap
from app.pipeline.completeness import complete_bounds


def _make_sents(texts: list[str], each: float = 6.0, language: str = "id") -> Transcript:
    words: list[Word] = []
    sentences: list[Sentence] = []
    for i, text in enumerate(texts):
        s_start = i * each
        s_end = s_start + each
        parts = text.split()
        w0 = len(words)
        step = each / max(1, len(parts))
        for j, tok in enumerate(parts):
            words.append(Word(w=tok, start=round(s_start + j * step, 3), end=round(s_start + (j + 1) * step - 0.05, 3)))
        sentences.append(Sentence(i=i, start=s_start, end=s_end, text=text, word_range=(w0, len(words))))
    return Transcript(language=language, duration=len(texts) * each, words=words, sentences=sentences)


def _cand(t: Transcript, s: int, e: int) -> Candidate:
    return Candidate(
        start_sentence=s,
        end_sentence=e,
        start=t.sentences[s].start,
        end=t.sentences[e].end,
        llm_score=80,
        category="hot_take",
        reason="r",
        hook="h",
        score=80,
    )


def test_extends_back_from_lowercase_continuation():
    t = _make_sents([
        "Ini tentang kebijakan presiden SBY.",
        "disebut dari tahun 2006 sampai sekarang.",
        "Program itu berjalan baik.",
        "Banyak warga merasakan manfaatnya.",
    ])
    out = complete_bounds(_cand(t, 1, 3), t, max_sec=60, boundaries=[])
    assert (out.start_sentence, out.end_sentence) == (0, 3)


def test_extends_back_from_bahkan_and_apalagi():
    t1 = _make_sents([
        "Pilkada dulu sangat kompetitif.",
        "Bahkan semua calon harus turun ke jalan.",
        "Warga sangat antusias.",
        "Hasilnya sangat ketat.",
    ])
    assert complete_bounds(_cand(t1, 1, 3), t1, max_sec=60, boundaries=[]).start_sentence == 0

    t2 = _make_sents([
        "Kampanye di kota besar mahal.",
        "Apalagi di daerah terpencil.",
        "Biaya logistiknya tinggi.",
        "Semua tim harus berhemat.",
    ])
    assert complete_bounds(_cand(t2, 1, 3), t2, max_sec=60, boundaries=[]).start_sentence == 0


def test_extends_forward_to_tapi_payoff():
    t = _make_sents([
        "Awalnya program ini berjalan lancar.",
        "Banyak dukungan dari berbagai pihak.",
        "Anggarannya juga cukup besar.",
        "Tapi terus sayangnya setelah 2014 semuanya berubah.",
        "Lalu topik baru dimulai.",
    ])
    out = complete_bounds(_cand(t, 0, 2), t, max_sec=60, boundaries=[])
    assert (out.start_sentence, out.end_sentence) == (0, 3)


def test_extends_forward_after_question():
    t = _make_sents([
        "Kita perlu melihat datanya dengan teliti.",
        "Kenapa hasilnya bisa seperti itu?",
        "Karena proses pengawasannya masih lemah.",
        "Itu menjadi pelajaran penting.",
    ])
    out = complete_bounds(_cand(t, 0, 1), t, max_sec=60, boundaries=[])
    assert (out.start_sentence, out.end_sentence) == (0, 2)


def test_respects_max_sec():
    t = _make_sents([
        "Ini konteks pembuka yang penting.",
        "Bahkan dampaknya terasa luas.",
        "Isi bahasan pertama cukup panjang.",
        "Isi bahasan kedua juga panjang.",
        "Tapi akhirnya selesai juga.",
    ], each=10.0)
    # Candidate 1..3 is 30s. Backward to 0 would be 40s (ok for max_sec=35? no, > 35s).
    out = complete_bounds(_cand(t, 1, 3), t, max_sec=35, boundaries=[])
    assert (out.start_sentence, out.end_sentence) == (1, 3)


def test_stops_at_topic_boundary():
    t = _make_sents([
        "Topik lama selesai di sini.",
        "Bahkan di topik baru ini ada hal menarik.",
        "Penjelasan inti topik baru.",
        "Tapi topik berikutnya bukan ini.",
    ])
    out = complete_bounds(_cand(t, 1, 2), t, max_sec=60, boundaries=[1, 3])
    assert (out.start_sentence, out.end_sentence) == (1, 2)


def test_stops_at_source_range_edge(tmp_path):
    t = _make_sents([
        "Rentang satu selesai.",
        "Bahkan rentang dua mulai di sini.",
        "Isi rentang dua.",
        "Tapi rentang tiga mulai di sini.",
    ], each=6.0)
    smap = SourceMap([RangeFile(0, 0.0, 6.0, "r0.mp4"), RangeFile(1, 6.0, 18.0, "r1.mp4"), RangeFile(2, 18.0, 24.0, "r2.mp4")], tmp_path)
    out = complete_bounds(_cand(t, 1, 2), t, max_sec=60, boundaries=[], source_map=smap)
    assert (out.start_sentence, out.end_sentence) == (1, 2)


def test_at_most_three_sentences_each_side():
    t = _make_sents([
        "Pembuka awal.",
        "Dan pertama.",
        "Dan kedua.",
        "Dan ketiga.",
        "Dan keempat.",
        "Dan inti utama bahasan.",
        "Dan penutup satu.",
        "Dan penutup dua.",
        "Dan penutup tiga.",
        "Dan penutup empat.",
    ])
    out = complete_bounds(_cand(t, 5, 5), t, max_sec=120, boundaries=[])
    assert (out.start_sentence, out.end_sentence) == (2, 8)


def test_complete_clip_unchanged():
    t = _make_sents([
        "Kalimat sebelumnya sudah selesai.",
        "Topik utama dimulai dengan jelas.",
        "Penjelasan lengkap ada di sini.",
        "Kesimpulan menutup bahasan ini.",
        "Pembahasan baru dimulai sekarang.",
    ])
    out = complete_bounds(_cand(t, 1, 3), t, max_sec=60, boundaries=[])
    assert (out.start_sentence, out.end_sentence) == (1, 3)


def test_first_and_last_sentence_no_index_error():
    t = _make_sents([
        "Bahkan kalimat pertama pun aman.",
        "Tapi kalimat terakhir juga aman?",
    ])
    out = complete_bounds(_cand(t, 0, 1), t, max_sec=60, boundaries=[])
    assert (out.start_sentence, out.end_sentence) == (0, 1)


def test_digit_or_quote_start_not_lowercase():
    t = _make_sents([
        "Kalimat sebelumnya.",
        "2014 itu tahun yang penting.",
        '"Bukan saya" katanya dengan tegas.',
        "Selesai dengan baik.",
    ])
    assert complete_bounds(_cand(t, 1, 3), t, max_sec=60, boundaries=[]).start_sentence == 1
    assert complete_bounds(_cand(t, 2, 3), t, max_sec=60, boundaries=[]).start_sentence == 2
