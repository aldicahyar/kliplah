import { describe, expect, it } from "vitest";
import type { JobStep } from "../api/projects";
import { formatStallNotice } from "../lib/format";
import {
  ACTIVITY_LABELS,
  STEP_STATUS_ICON,
  formatEta,
  stallThresholdSec,
  summarizeDoneParts,
} from "../lib/steps";

function makeStep(overrides: Partial<JobStep> = {}): JobStep {
  return {
    id: "step-1",
    job_id: "job-1",
    project_id: "proj-1",
    stage: "moments",
    seq: 1,
    key: "moments.window",
    label: "Bagian 1 dari 8 · menit 00:00–03:00",
    part: 1,
    total_parts: 8,
    status: "done",
    started_at: "2026-12-05T10:00:00Z",
    finished_at: "2026-12-05T10:09:40Z",
    activity: null,
    detail: { candidates: [] },
    ...overrides,
  };
}

describe("lib/steps", () => {
  it("maps every step status to a text-only icon without emojis", () => {
    expect(STEP_STATUS_ICON).toEqual({
      done: "✓",
      running: "●",
      pending: "○",
      failed: "×",
      retried: "↻",
      cached: "=",
      interrupted: "!",
      skipped: "–",
      cancelled: "–",
    });
  });

  it("exposes exact Indonesian activity labels", () => {
    expect(ACTIVITY_LABELS).toEqual({
      reading: "AI membaca bagian ini… (biasanya 1–3 mnt)",
      writing: "AI menulis jawaban",
      checking: "Memeriksa kandidat",
      reframe: "Deteksi wajah",
      layout: "Tata letak",
      thumbnail: "Thumbnail",
    });
  });

  it("formats ETA values in Indonesian across seconds, minutes, hours, and unknowns", () => {
    expect(formatEta(null)).toBe("menghitung…");
    expect(formatEta(undefined)).toBe("menghitung…");
    expect(formatEta(-1)).toBe("menghitung…");
    expect(formatEta(Number.NaN)).toBe("menghitung…");
    expect(formatEta(Infinity)).toBe("menghitung…");

    expect(formatEta(0)).toBe("±0 dtk");
    expect(formatEta(40)).toBe("±40 dtk");
    expect(formatEta(59)).toBe("±59 dtk");
    expect(formatEta(60)).toBe("±1 mnt");
    expect(formatEta(3480)).toBe("±58 mnt");
    expect(formatEta(3600)).toBe("±1 jam");
    expect(formatEta(4200)).toBe("±1 jam 10 mnt");
    expect(formatEta(7200)).toBe("±2 jam");
    expect(formatEta(7190)).toBe("±2 jam");
  });

  it("uses 300s stall threshold for reading activity and 60s otherwise", () => {
    expect(stallThresholdSec("reading")).toBe(300);
    expect(stallThresholdSec("writing")).toBe(60);
    expect(stallThresholdSec("checking")).toBe(60);
    expect(stallThresholdSec("reframe")).toBe(60);
    expect(stallThresholdSec(null)).toBe(60);
    expect(stallThresholdSec(undefined)).toBe(60);
  });

  it("supports custom stall threshold in formatStallNotice while preserving 60s default", () => {
    const nowMs = Date.parse("2026-12-05T10:05:20Z");
    const last120 = "2026-12-05T10:03:20Z";
    const last300 = "2026-12-05T10:00:20Z";
    const last320 = "2026-12-05T10:00:00Z";

    expect(formatStallNotice(last120, null, nowMs)).toBe("Tidak ada kemajuan sejak 2m0s lalu");
    expect(formatStallNotice(last120, null, nowMs, 300)).toBeNull();
    expect(formatStallNotice(last300, null, nowMs, 300)).toBeNull();
    expect(formatStallNotice(last320, null, nowMs, 300)).toBe(
      "Tidak ada kemajuan sejak 5m20s lalu",
    );
  });

  it("summarizes done parts matching the spec example (retried + window halves without double-counting)", () => {
    const steps: JobStep[] = [
      makeStep({
        id: "s1",
        seq: 1,
        part: 1,
        detail: { candidates: [{ start: 10, end: 40, hook: "H1", score: 80 }] },
      }),
      makeStep({
        id: "s2",
        seq: 2,
        part: 2,
        status: "retried",
        finished_at: "2026-12-05T10:05:00Z",
        detail: {
          error: "timeout",
          candidates: [
            { start: 100, end: 130, hook: "Old1", score: 70 },
            { start: 140, end: 170, hook: "Old2", score: 70 },
          ],
        },
      }),
      makeStep({
        id: "s2a",
        seq: 3,
        key: "moments.window_half",
        label: "Bagian 2 · belahan 1 dari 2",
        part: 1,
        total_parts: 2,
        started_at: "2026-12-05T10:05:00Z",
        finished_at: "2026-12-05T10:06:00Z",
        detail: {
          candidates: [
            { start: 192, end: 221, hook: "Kenapa GTA sulit ditiru", score: 88 },
          ],
        },
      }),
      makeStep({
        id: "s2b",
        seq: 4,
        key: "moments.window_half",
        label: "Bagian 2 · belahan 2 dari 2",
        part: 2,
        total_parts: 2,
        started_at: "2026-12-05T10:06:00Z",
        finished_at: "2026-12-05T10:07:00Z",
        detail: { candidates: [] },
      }),
      makeStep({ id: "s3", seq: 5, part: 3, detail: { candidates: [{}, {}] } }),
      makeStep({ id: "s4", seq: 6, part: 4, detail: { candidates: [{}, {}] } }),
      makeStep({ id: "s5", seq: 7, part: 5, detail: { candidates: [{}] } }),
      makeStep({ id: "s6", seq: 8, part: 6, detail: { candidates: [{}] } }),
      makeStep({ id: "s7", seq: 9, part: 7, detail: { candidates: [{}, {}] } }),
      makeStep({ id: "s8", seq: 10, part: 8, detail: { candidates: [{}] } }),
      makeStep({
        id: "s9",
        seq: 11,
        part: 9,
        status: "running",
        finished_at: null,
        activity: "writing",
        detail: { tokens: 312, tok_per_sec: 2.1 },
      }),
    ];

    expect(summarizeDoneParts(steps)).toBe(
      "Selesai: bagian 1–8 · rata-rata 9 mnt 40 dtk · 11 kandidat · bagian 2 dicoba ulang",
    );
  });

  it("returns empty string when no finished parts exist and handles cached/non-moment parts", () => {
    expect(summarizeDoneParts([])).toBe("");
    expect(
      summarizeDoneParts([
        makeStep({ status: "running", finished_at: null }),
        makeStep({ id: "s-none", key: "moments.select", part: null, total_parts: null }),
      ]),
    ).toBe("");

    expect(
      summarizeDoneParts([
        makeStep({
          id: "c1",
          part: 1,
          status: "cached",
          finished_at: "2026-12-05T10:00:01Z",
          detail: { candidates: [{}, {}, {}] },
        }),
        makeStep({
          id: "d2",
          part: 2,
          status: "done",
          started_at: "2026-12-05T10:00:00Z",
          finished_at: "2026-12-05T10:00:40Z",
          detail: { candidates: [{}, {}] },
        }),
      ]),
    ).toBe("Selesai: bagian 1–2 · rata-rata 40 dtk · 5 kandidat");

    expect(
      summarizeDoneParts([
        makeStep({
          id: "tr1",
          stage: "translate",
          key: "translate.batch",
          part: 1,
          total_parts: 3,
          started_at: "2026-12-05T10:00:00Z",
          finished_at: "2026-12-05T10:00:40Z",
          detail: null,
        }),
        makeStep({
          id: "tr3",
          stage: "translate",
          key: "translate.batch",
          part: 3,
          total_parts: 3,
          started_at: "2026-12-05T10:01:00Z",
          finished_at: "2026-12-05T10:01:40Z",
          detail: null,
        }),
      ]),
    ).toBe("Selesai: bagian 1, 3 · rata-rata 40 dtk");
  });
});
