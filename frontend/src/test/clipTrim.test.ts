import { describe, expect, it } from "vitest";
import type { NormalizedPiece, TranscriptSentence } from "../lib/clipPreview";
import {
  clipDurationSec,
  durationWarning,
  nudgeBound,
  toPatchPieces,
} from "../lib/clipTrim";

const SENTENCES: TranscriptSentence[] = [
  { i: 0, start: 0, end: 4, text: "Kalimat satu." },
  { i: 1, start: 4, end: 9, text: "Kalimat dua." },
  { i: 2, start: 9, end: 15, text: "Kalimat tiga." },
  { i: 3, start: 15, end: 20, text: "Kalimat empat." },
];

const PIECE = (start: number, end: number, projectId = "p1"): NormalizedPiece => ({
  projectId,
  start,
  end,
});

describe("clipTrim (Task 5)", () => {
  it("nudges start and end by sentence boundaries", () => {
    const base = [PIECE(5, 14)];
    expect(nudgeBound(base, "start", "sentence+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(4, 14),
    ]);
    expect(nudgeBound(base, "start", "sentence-", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(9, 14),
    ]);
    expect(nudgeBound(base, "end", "sentence+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(5, 15),
    ]);
    expect(nudgeBound(base, "end", "sentence-", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(5, 9),
    ]);
  });

  it("moves to previous/next sentence when already aligned and returns null at outer bounds", () => {
    const aligned = [PIECE(4, 15)];
    expect(nudgeBound(aligned, "start", "sentence+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(0, 15),
    ]);
    expect(nudgeBound(aligned, "end", "sentence+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(4, 20),
    ]);
    expect(nudgeBound([PIECE(0, 15)], "start", "sentence+", SENTENCES, { durationSec: 20 })).toBeNull();
    expect(nudgeBound([PIECE(4, 20)], "end", "sentence+", SENTENCES, { durationSec: 20 })).toBeNull();
  });

  it("nudges finely by 0.5s clamped to 0 and durationSec", () => {
    expect(nudgeBound([PIECE(5, 14)], "start", "fine+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(4.5, 14),
    ]);
    expect(nudgeBound([PIECE(0.3, 14)], "start", "fine+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(0, 14),
    ]);
    expect(nudgeBound([PIECE(0, 14)], "start", "fine+", SENTENCES, { durationSec: 20 })).toBeNull();
    expect(nudgeBound([PIECE(5, 14)], "end", "fine+", SENTENCES, { durationSec: 14.2 })).toEqual([
      PIECE(5, 14.2),
    ]);
    expect(nudgeBound([PIECE(5, 14.2)], "end", "fine+", SENTENCES, { durationSec: 14.2 })).toBeNull();
  });

  it("rejects shortening below 1 second and handles empty sentence list", () => {
    expect(nudgeBound([PIECE(5, 6.2)], "start", "fine-", SENTENCES, { durationSec: 20 })).toBeNull();
    expect(nudgeBound([PIECE(5, 6.2)], "end", "fine-", SENTENCES, { durationSec: 20 })).toBeNull();
    expect(nudgeBound([PIECE(5, 6.5)], "start", "fine-", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(5.5, 6.5),
    ]);

    expect(nudgeBound([PIECE(5, 14)], "start", "sentence+", [], { durationSec: 20 })).toBeNull();
    expect(nudgeBound([PIECE(5, 14)], "end", "sentence-", [], { durationSec: 20 })).toBeNull();
    expect(nudgeBound([PIECE(5, 14)], "start", "fine+", [], { durationSec: 20 })).toEqual([
      PIECE(4.5, 14),
    ]);
  });

  it("changes only first piece start and last piece end in multi-piece clips", () => {
    const multi = [PIECE(5, 10, "p1"), PIECE(12, 18, "p1")];
    expect(nudgeBound(multi, "start", "sentence+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(4, 10, "p1"),
      PIECE(12, 18, "p1"),
    ]);
    expect(nudgeBound(multi, "end", "sentence+", SENTENCES, { durationSec: 20 })).toEqual([
      PIECE(5, 10, "p1"),
      PIECE(12, 20, "p1"),
    ]);
    expect(clipDurationSec(multi)).toBe(11);
  });

  it("formats durationWarning against project bounds", () => {
    expect(durationWarning(25, 30, 90)).toBe("Durasi di luar batas project (30-90 dtk).");
    expect(durationWarning(95, 30, 90)).toBe("Durasi di luar batas project (30-90 dtk).");
    expect(durationWarning(60, 30, 90)).toBeNull();
    expect(durationWarning(60, null, null)).toBeNull();
  });

  it("toPatchPieces preserves extra fields from original pieces", () => {
    const original = [
      { project_id: "p1", start: 5, end: 10, custom: "keep" },
      { project_id: "p1", start: 12, end: 18, flag: true },
    ];
    const next = [PIECE(4, 10, "p1"), PIECE(12, 19, "p1")];
    expect(toPatchPieces(original, next)).toEqual([
      { project_id: "p1", start: 4, end: 10, custom: "keep" },
      { project_id: "p1", start: 12, end: 19, flag: true },
    ]);
  });
});
