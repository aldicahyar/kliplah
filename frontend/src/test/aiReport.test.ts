import { describe, expect, it } from "vitest";
import { describeAiReport, formatModelLabel, momentsProgressText } from "../lib/aiReport";

const base = {
  windows_total: 8,
  windows_ok: 8,
  failed_windows: [] as number[],
  reason: null as string | null,
  message: null,
  stopped_early: false,
  fallback: false,
  trimmed: 0,
  dropped_duration: 0,
  model: "ollama:qwen3:4b",
};

describe("describeAiReport (V2 P-14/P-20)", () => {
  it("returns nothing for a missing or fully successful report", () => {
    expect(describeAiReport(null)).toBeNull();
    expect(describeAiReport({ ...base, status: "ok" })).toBeNull();
  });

  it("reports a partial run with counts, the reason and a retry action", () => {
    const d = describeAiReport({
      ...base,
      status: "partial",
      windows_ok: 6,
      failed_windows: [3, 4],
      reason: "timeout",
      trimmed: 2,
    });
    expect(d).not.toBeNull();
    expect(d?.title).toBe("ANALISIS AI SELESAI SEBAGIAN");
    expect(d?.message).toContain("Analisis AI selesai sebagian: 6 dari 8 bagian");
    expect(d?.message).toContain("model terlalu lama merespons");
    expect(d?.message).toContain("2 momen dipangkas");
    expect(d?.actionLabel).toBe("Ulangi bagian yang gagal");
    expect(d?.retryFailedOnly).toBe(true);
  });

  it("reports an out-of-memory failure plainly with a way out", () => {
    const d = describeAiReport({
      ...base,
      status: "failed",
      windows_ok: 0,
      failed_windows: [0, 1, 2, 3, 4, 5, 6, 7],
      reason: "out_of_memory",
      fallback: true,
      model: "fallback:no_ai",
    });
    expect(d?.title).toBe("ANALISIS AI GAGAL");
    expect(d?.message).toContain("Analisis AI gagal: memori tidak cukup");
    expect(d?.message).toContain("tanpa AI");
    expect(d?.actionLabel).toBe("Cari momen ulang");
    expect(d?.retryFailedOnly).toBe(false);
    expect(d?.role).toBe("alert");
  });

  it("explains a run where the AI found nothing that fits", () => {
    const d = describeAiReport({ ...base, status: "no_candidates", fallback: true, dropped_duration: 3 });
    expect(d?.title).toBe("TIDAK ADA MOMEN AI YANG LOLOS");
    expect(d?.message).toContain("3 momen dibuang");
  });

  it("ignores malformed input", () => {
    expect(describeAiReport({ status: 5 } as unknown as Record<string, unknown>)).toBeNull();
  });
});

describe("formatModelLabel", () => {
  it("labels the no-AI fallback clearly instead of the raw model id", () => {
    expect(formatModelLabel("fallback:no_ai")).toBe("TANPA AI (CADANGAN)");
    expect(formatModelLabel("ollama:qwen3:4b")).toBe("MODEL: OLLAMA:QWEN3:4B");
    expect(formatModelLabel("  ")).toBeNull();
    expect(formatModelLabel(null)).toBeNull();
  });
});

describe("momentsProgressText", () => {
  it("adds failed parts to the running window progress", () => {
    expect(momentsProgressText({ phase: "windows", part: 3, total_parts: 8 })).toBe("Momen: 3 dari 8 bagian");
    expect(momentsProgressText({ phase: "windows", part: 5, total_parts: 8, failed_parts: 2 })).toBe(
      "Momen: 5 dari 8 bagian · 2 bagian gagal",
    );
    expect(momentsProgressText({ phase: "materials", part: 1, total_parts: 3 })).toBe(
      "Menulis materi klip (1 dari 3)",
    );
  });
});
