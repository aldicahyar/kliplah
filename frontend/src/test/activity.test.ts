import { describe, expect, it } from "vitest";
import {
  BASE_TITLE,
  buildTabTitle,
  detectFinished,
  isJobProgressMeasured,
  type ActivityActiveItem,
} from "../lib/activity";
import type { ActivityOut } from "../api/activity";

function act(overrides: Partial<ActivityActiveItem> = {}): ActivityActiveItem {
  return {
    id: "p1",
    title: "Video",
    status: "processing",
    stage: null,
    progress: 0,
    progress_detail: null,
    started_at: null,
    ...overrides,
  };
}

function rec(id: string, status: "ready" | "failed" | "awaiting_moments", title = "Video") {
  return {
    id,
    title,
    status,
    updated_at: "2026-12-09T12:00:00Z",
  };
}

describe("activity", () => {
  it("judul satu project terukur", () => {
    expect(buildTabTitle([act({ status: "processing", stage: "moments", progress: 0.42 })], null)).toBe(
      "42% Momen - Kliplah",
    );
  });

  it("tidak terukur tanpa persen", () => {
    expect(buildTabTitle([act({ status: "processing", stage: "moments", progress: 0 })], null)).toBe(
      "Momen - Kliplah",
    );
  });

  it("dua aktif: yang processing paling awal + jumlah", () => {
    expect(
      buildTabTitle(
        [act({ id: "a", status: "processing", stage: "moments", progress: 0.42 }), act({ id: "b", status: "queued" })],
        null,
      ),
    ).toBe("42% Momen (+1) - Kliplah");
  });

  it("semua antre", () => {
    expect(buildTabTitle([act({ id: "a", status: "queued" }), act({ id: "b", status: "queued" })], null)).toBe(
      "Antre (+1) - Kliplah",
    );
  });

  it("kosong kembali ke judul asli", () => {
    expect(buildTabTitle([], null)).toBe(BASE_TITLE);
  });

  it("selesai memotong judul 40 karakter", () => {
    expect(buildTabTitle([], { id: "a", title: "x".repeat(50), status: "ready" })).toBe(
      `Selesai · ${"x".repeat(40)}… - Kliplah`,
    );
  });

  it("detectFinished hanya dari aktif sebelumnya", () => {
    const data: ActivityOut = { active: [], recent: [rec("a", "ready"), rec("b", "failed")] };
    expect(detectFinished(new Set(["a"]), data).map((n) => n.id)).toEqual(["a"]);
  });

  it("hilang dari aktif tanpa recent tidak dianggap selesai", () => {
    expect(detectFinished(new Set(["c"]), { active: [], recent: [] })).toEqual([]);
  });

  it("unduhan dengan total diketahui dianggap terukur", () => {
    expect(
      isJobProgressMeasured({ progress: 0, progress_detail: { phase: "downloading", total_bytes: 10 } }),
    ).toBe(true);
  });
});
