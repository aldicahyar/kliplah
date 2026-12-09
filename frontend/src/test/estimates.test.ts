import { describe, expect, it } from "vitest";
import type { StageRate } from "../api/system";
import {
  describeBasis,
  estimateTotalSec,
  formatBasis,
  formatRate,
} from "../lib/estimates";

function rate(overrides: Partial<StageRate> = {}): StageRate {
  return {
    stage: "moments",
    group: "utuh",
    model: null,
    sec_per_min: 84,
    fixed_sec: 0,
    samples: 5,
    source: "history",
    ...overrides,
  };
}

function hist(stage: string, samples: number): StageRate {
  return rate({ stage, samples, source: "history" });
}

function formula(stage: string): StageRate {
  return rate({ stage, samples: 0, source: "formula" });
}

describe("estimates", () => {
  it("estimateTotalSec menjumlah tahap berlaku", () => {
    const rates: StageRate[] = [
      rate({ stage: "ingest", sec_per_min: 4 }),
      rate({ stage: "audio", sec_per_min: 0.2 }),
      rate({ stage: "transcribe", model: "small", sec_per_min: 28 }),
      rate({ stage: "moments", sec_per_min: 84 }),
      rate({ stage: "prepare", sec_per_min: 27 }),
    ];
    expect(
      estimateTotalSec(rates, {
        minutes: 30,
        group: "utuh",
        whisperModel: "small",
        momentSource: "ollama",
      }),
    ).toBeCloseTo((4 + 0.2 + 28 + 84 + 27) * 30);

    expect(
      estimateTotalSec(rates, {
        minutes: 30,
        group: "utuh",
        whisperModel: "small",
        momentSource: "claude_manual",
      }),
    ).toBeCloseTo((4 + 0.2 + 28 + 27) * 30);
  });

  it("formatRate menulis detik tetap", () => {
    expect(formatRate(rate({ sec_per_min: 84, fixed_sec: 0 }))).toBe("~84 dtk/menit");
    expect(formatRate(rate({ sec_per_min: 96, fixed_sec: 200 }))).toBe(
      "~96 dtk/menit + 200 dtk",
    );
  });

  it("formatBasis menulis jumlah project atau rumus", () => {
    expect(formatBasis(hist("moments", 5))).toBe("5 proj");
    expect(formatBasis(formula("moments"))).toBe("rumus");
  });

  it("describeBasis campuran", () => {
    expect(
      describeBasis([hist("moments", 5), hist("transcribe", 3), formula("prepare")]),
    ).toBe("Sebagian dari riwayat (Momen, Transkripsi), sisanya rumus bawaan");
  });

  it("describeBasis semua riwayat memakai sampel terkecil", () => {
    expect(describeBasis([hist("moments", 5), hist("prepare", 3)])).toBe(
      "Dari riwayat 3 project",
    );
  });

  it("describeBasis semua rumus", () => {
    expect(describeBasis([formula("ingest"), formula("prepare")])).toBe("Rumus bawaan");
  });
});
