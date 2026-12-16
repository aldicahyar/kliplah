"""Rasterize Twemoji SVGs (CC-BY 4.0) to 512x512 transparent RGBA PNGs.

Run from ``backend/`` with an external rasterizer (never added to app deps):
    uvx --with resvg-py python scripts/rasterize_emoji.py
"""
from __future__ import annotations

import concurrent.futures
import json
import sys
import urllib.request
from pathlib import Path

import resvg_py  # type: ignore[import-not-found]

TWEMOJI_VERSION = "17.0.3"
SVG_BASE_URL = f"https://cdn.jsdelivr.net/gh/jdecked/twemoji@{TWEMOJI_VERSION}/assets/svg"
SIZE_PX = 512

BACKEND_DIR = Path(__file__).resolve().parents[1]
EMOJI_SET_PATH = BACKEND_DIR / "app" / "data" / "emoji_set.json"
EMOJI_DIR = BACKEND_DIR / "assets" / "emoji"


def _fetch_svg(stem: str) -> str:
    url = f"{SVG_BASE_URL}/{stem}.svg"
    req = urllib.request.Request(url, headers={"User-Agent": "kliplah-emoji-rasterizer/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read().decode("utf-8")


def _rasterize_entry(entry: dict) -> tuple[str, int]:
    filename = entry["file"]
    stem = Path(filename).stem
    svg = _fetch_svg(stem)
    png_bytes = resvg_py.svg_to_bytes(svg_string=svg, width=SIZE_PX, height=SIZE_PX)
    if not png_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        raise RuntimeError(f"Output bukan PNG untuk {filename}")
    out_path = EMOJI_DIR / filename
    tmp = out_path.with_suffix(".tmp.png")
    tmp.write_bytes(png_bytes)
    tmp.replace(out_path)
    return filename, len(png_bytes)


def main() -> None:
    entries = json.loads(EMOJI_SET_PATH.read_text(encoding="utf-8"))
    EMOJI_DIR.mkdir(parents=True, exist_ok=True)
    failures: list[tuple[str, Exception]] = []
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        future_map = {pool.submit(_rasterize_entry, e): e for e in entries}
        for fut in concurrent.futures.as_completed(future_map):
            entry = future_map[fut]
            try:
                fname, nbytes = fut.result()
                done += 1
                if done % 25 == 0 or done == len(entries):
                    print(f"[{done}/{len(entries)}] {fname} ({nbytes} B)")
            except Exception as exc:  # noqa: BLE001
                failures.append((entry["file"], exc))
    if failures:
        for fname, exc in failures:
            print(f"FAILED {fname}: {exc}", file=sys.stderr)
        sys.exit(1)
    print(f"Rasterized {done} emojis at {SIZE_PX}x{SIZE_PX} from jdecked/twemoji@{TWEMOJI_VERSION}")


if __name__ == "__main__":
    main()
