import { describe, expect, it } from "vitest";
import type { SubtitleLine } from "../api/clips";
import {
  MIN_LINE_SEC,
  NUDGE_SEC,
  activeLineId,
  canNudge,
  countMatches,
  formatClock,
  mergeWithNext,
  removeLine,
  replaceAll,
  restoreLine,
  setLineTime,
  splitLine,
} from "../lib/subtitleEdit";

function line(id: number, start: number, end: number, text: string, words?: SubtitleLine["words"]): SubtitleLine {
  return { id, start, end, text, edited: false, source: "whisper", words };
}

describe("subtitleEdit", () => {
  it("formatClock formats mm:ss,cc", () => {
    expect(formatClock(61.2)).toBe("01:01,20");
    expect(formatClock(0)).toBe("00:00,00");
    expect(formatClock(1.256)).toBe("00:01,26");
  });

  it("setLineTime clamps to neighbours, duration, and MIN_LINE_SEC", () => {
    const lines = [line(0, 0, 2, "satu"), line(1, 2.5, 4, "dua"), line(2, 4.5, 6, "tiga")];

    const clampedStart = setLineTime(lines, 1, "start", 1.5, 10);
    expect(clampedStart[1].start).toBe(2);

    const clampedEnd = setLineTime(lines, 1, "end", 5.0, 10);
    expect(clampedEnd[1].end).toBe(4.5);

    const minLen = setLineTime(lines, 1, "end", 2.55, 10);
    expect(minLen[1].end).toBe(2.5 + MIN_LINE_SEC);

    expect(canNudge(lines, 1, "start", -NUDGE_SEC, 10)).toBe(true);
    expect(canNudge(lines, 0, "start", -NUDGE_SEC, 10)).toBe(false);
    expect(canNudge(lines, 2, "end", NUDGE_SEC, 6)).toBe(false);
  });

  it("splitLine splits words and time at cursor", () => {
    const lines = [
      line(0, 0, 1.0, "halo semua orang", [
        { w: "halo", start: 0, end: 0.3, approx: false },
        { w: "semua", start: 0.4, end: 0.7, approx: false },
        { w: "orang", start: 0.8, end: 1.0, approx: false },
      ]),
    ];

    const out = splitLine(lines, 0, 5, 10);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: 0, start: 0, end: 0.4, text: "halo" });
    expect(out[1]).toMatchObject({ id: 10, start: 0.4, end: 1.0, text: "semua orang" });
    expect(out[0].words).toHaveLength(1);
    expect(out[1].words).toHaveLength(2);

    // No-op if either side is empty
    expect(splitLine(lines, 0, 0, 10)).toEqual(lines);
    expect(splitLine(lines, 0, 16, 10)).toEqual(lines);
  });

  it("mergeWithNext joins text with one space (or empty for ja) and keeps first id", () => {
    const lines = [
      line(3, 0, 1, "halo", [{ w: "halo", start: 0, end: 1 }]),
      line(4, 1, 2, "dunia", [{ w: "dunia", start: 1, end: 2 }]),
    ];
    const merged = mergeWithNext(lines, 3, "id");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: 3, start: 0, end: 2, text: "halo dunia" });
    expect(merged[0].words).toHaveLength(2);

    const jaMerged = mergeWithNext([line(0, 0, 1, "今"), line(1, 1, 2, "日")], 0, "ja");
    expect(jaMerged[0].text).toBe("今日");
  });

  it("removeLine and restoreLine round-trip", () => {
    const lines = [line(0, 0, 1, "a"), line(1, 1, 2, "b"), line(2, 2, 3, "c")];
    const res = removeLine(lines, 1);
    expect(res.lines.map((l) => l.id)).toEqual([0, 2]);
    expect(res.index).toBe(1);
    const restored = restoreLine(res.lines, res.removed, res.index);
    expect(restored.map((l) => l.id)).toEqual([0, 1, 2]);
  });

  it("countMatches and replaceAll match whole words case-insensitively", () => {
    const lines = [
      line(0, 0, 1, "Ada yang tahu"),
      line(1, 1, 2, "adalah kata lain, bukan ada."),
    ];
    expect(countMatches(lines, "ada")).toBe(2);
    expect(countMatches(lines, "")).toBe(0);

    const { lines: replaced, changed } = replaceAll(lines, "ada", "Ada");
    expect(changed).toBe(1);
    expect(replaced[0].text).toBe("Ada yang tahu");
    expect(replaced[1].text).toBe("adalah kata lain, bukan Ada.");

    const { changed: changedBoth } = replaceAll(lines, "ada", "baru");
    expect(changedBoth).toBe(2);
  });

  it("activeLineId finds line at playback time", () => {
    const lines = [line(10, 0.5, 1.5, "a"), line(20, 2.0, 3.0, "b")];
    expect(activeLineId(lines, 0.2)).toBeNull();
    expect(activeLineId(lines, 0.5)).toBe(10);
    expect(activeLineId(lines, 1.8)).toBeNull();
    expect(activeLineId(lines, 2.5)).toBe(20);
  });
});
