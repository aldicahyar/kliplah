import json
from pathlib import Path

import pytest

from app.pipeline.ass_v2 import _hook_max_width
from app.pipeline.words import wrap_text

CASES = json.loads(
    (Path(__file__).resolve().parents[3] / "shared" / "wrap_cases.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_shared_wrap_cases(case):
    max_w = _hook_max_width(case["hook_size"])
    assert max_w == case["expected_max_width"]
    assert wrap_text(case["text"], max_w) == case["expected"]
