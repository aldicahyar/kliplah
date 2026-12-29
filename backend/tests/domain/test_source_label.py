"""V21: which source name a project shows, and the two texts made from it."""
from types import SimpleNamespace

import pytest

from app.core.errors import AppError
from app.domain.source_label import source_from_tags, source_info, source_override

FIELDS = ("channel", "source_platform", "source_name", "file_source_platform", "file_source_name")


def _fields(**values) -> SimpleNamespace:
    return SimpleNamespace(**{"source_type": "youtube", **dict.fromkeys(FIELDS), **values})


@pytest.mark.parametrize("platform, label, credit", [
    ("youtube", "YT: Budi", "Sumber: YouTube - Budi"),
    ("tiktok", "TikTok: Budi", "Sumber: TikTok - Budi"),
    ("instagram", "IG: Budi", "Sumber: Instagram - Budi"),
    ("lainnya", "Budi", "Sumber: Budi"),
])
def test_texts_per_platform(platform, label, credit):
    info = source_info(_fields(source_type="upload", source_platform=platform, source_name="Budi"))
    assert (info.label_text, info.credit_text) == (label, credit)


def test_priority():
    yt = source_info(_fields(channel="Deddy Corbuzier"))
    assert (yt.name, yt.origin, yt.label_text) == ("Deddy Corbuzier", "youtube", "YT: Deddy Corbuzier")
    typed = source_info(_fields(channel="Deddy Corbuzier", source_name="Close The Door"))
    assert (typed.name, typed.platform, typed.origin, typed.auto_name) == (
        "Close The Door", "youtube", "manual", "Deddy Corbuzier")
    only_platform = source_info(_fields(channel="Budi", source_platform="tiktok"))
    assert (only_platform.label_text, only_platform.origin) == ("TikTok: Budi", "youtube")
    assert (yt.overridden, typed.overridden, only_platform.overridden) == (False, True, True)


def test_youtube_without_a_channel_has_no_name():
    info = source_info(_fields())
    assert (info.name, info.origin, info.auto_platform, info.label_text) == (None, "none", "youtube", "")


def test_local_file():
    known = source_info(_fields(source_type="upload", file_source_platform="tiktok", file_source_name="Budi"))
    assert (known.label_text, known.origin, known.suggestion) == ("TikTok: Budi", "file", None)
    guess = source_info(_fields(source_type="upload", file_source_name="Budi"))
    assert (guess.name, guess.origin, guess.suggestion) == (None, "none", "Budi")
    assert (guess.label_text, guess.credit_text) == ("", "")
    typed = source_info(_fields(source_type="upload", file_source_name="Budi", source_name="Ani"))
    assert (typed.label_text, typed.platform, typed.suggestion) == ("Ani", "lainnya", None)


def test_long_channel_is_cut():
    name = source_info(_fields(channel="a" * 59 + " " + "b" * 20)).name
    assert name == "a" * 59


def test_channel_of_an_upload_is_ignored():
    assert source_info(_fields(source_type="upload", channel="X")).origin == "none"


@pytest.mark.parametrize("url, platform", [
    ("https://www.youtube.com/watch?v=a", "youtube"),
    ("https://youtu.be/a", "youtube"),
    ("http://vt.tiktok.com/x", "tiktok"),
    ("https://www.instagram.com/reel/x", "instagram"),
    ("https://notyoutube.com/x", None),
    ("https://youtube.com.contoh.id/x", None),
    ("ftp://youtube.com/x", None),
    ("https://[rusak", None),
])
def test_origin_link(url, platform):
    assert source_from_tags({"ARTIST": "Budi", "PURL": url}) == (platform, "Budi")


def test_link_inside_text_is_not_an_origin():
    tags = {"artist": "Budi", "comment": "Tonton https://youtube.com/watch?v=a sekarang"}
    assert source_from_tags(tags) == (None, "Budi")


def test_name_from_tags():
    assert source_from_tags({"artist": " ", "author": "Ani"}) == (None, "Ani")
    assert source_from_tags({"artist": 5}) == (None, None)
    assert source_from_tags({"artist": "Budi", "Uploader": "Kanal Budi"}) == (None, "Kanal Budi")
    assert source_from_tags({"artist": "a" * 80}) == (None, "a" * 60)


@pytest.mark.parametrize("platform, name, expected", [
    ("youtube", "Budi", (None, None)),
    (None, "  ", (None, None)),
    ("tiktok", " A \n B ", ("tiktok", "A B")),
    ("tiktok", "Budi", ("tiktok", None)),
    ("youtube", "Ani", (None, "Ani")),
])
def test_override_keeps_only_real_corrections(platform, name, expected):
    assert source_override(platform, name, _fields(channel="Budi")) == expected


def test_override_rejects_bad_values():
    fields = _fields(channel="Budi")
    with pytest.raises(AppError) as long_name:
        source_override(None, "a" * 61, fields)
    assert (long_name.value.code, long_name.value.message) == ("VALIDATION", "Nama sumber paling panjang 60 huruf.")
    with pytest.raises(AppError) as platform:
        source_override("x", None, fields)
    assert platform.value.message == "Platform sumber harus salah satu dari: youtube, tiktok, instagram, lainnya."


def test_going_back_to_other_is_not_a_correction():
    fields = _fields(source_type="upload")
    assert source_override("lainnya", None, fields) == (None, None)
    assert source_override("tiktok", None, fields) == ("tiktok", None)
    assert source_override("lainnya", None, _fields(channel="Budi")) == ("lainnya", None)
