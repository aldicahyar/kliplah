import { describe, expect, it } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { planAutoSfx } from "../editor/audio/autoSfx";
import { MAX_SFX, type SfxItem } from "../editor/audio/clipAudio";

function counter() {
  let n = 0;
  return () => `auto-${++n}`;
}

function makeManual(start: number, id = "m1"): SfxItem {
  return { id, source: "builtin", sound_id: "pop", start, volume: 100, auto: false };
}

describe("planAutoSfx", () => {
  it("finds hook, number, and hook word prefix matches while skipping stop words", () => {
    const lines: SubtitleLine[] = [
      {
        id: 1,
        start: 1,
        end: 6,
        text: "Ada 3 pesawatnya yang cepat",
        words: [
          { w: "Ada", start: 1, end: 1.5 },
          { w: "3", start: 4.0, end: 4.2 },
          { w: "pesawatnya", start: 8.0, end: 8.5 },
          { w: "yang", start: 12.0, end: 12.2 },
          { w: "cepat", start: 14.0, end: 14.5 },
        ],
      },
    ];
    const res = planAutoSfx({
      lines,
      hookText: "Pesawat yang hebat",
      hookEnabled: true,
      density: "sedang",
      manual: [],
      duration: 20,
      languageOf: () => "id",
      available: () => true,
      newId: counter(),
    });
    expect(res.items.map((i) => ({ sound: i.sound_id, start: i.start, auto: i.auto }))).toEqual([
      { sound: "whoosh", start: 0, auto: true },
      { sound: "ding", start: 4.0, auto: true },
      { sound: "pop", start: 8.0, auto: true },
    ]);
  });

  it("omits hook when disabled or empty and lets hook beat number at 1.0 s on sedang", () => {
    const lines: SubtitleLine[] = [
      {
        id: 1,
        start: 0.5,
        end: 2,
        text: "nomor 5",
        words: [
          { w: "nomor", start: 0.5, end: 0.9 },
          { w: "5", start: 1.0, end: 1.5 },
        ],
      },
    ];
    const on = planAutoSfx({
      lines,
      hookText: "Hook",
      hookEnabled: true,
      density: "sedang",
      manual: [],
      duration: 10,
      languageOf: () => "id",
      available: () => true,
      newId: counter(),
    });
    expect(on.items.map((i) => i.sound_id)).toEqual(["whoosh"]);

    const off = planAutoSfx({
      lines,
      hookText: "Hook",
      hookEnabled: false,
      density: "sedang",
      manual: [],
      duration: 10,
      languageOf: () => "id",
      available: () => true,
      newId: counter(),
    });
    expect(off.items.map((i) => i.sound_id)).toEqual(["ding"]);
  });

  it("respects spacing against manual sfx across densities", () => {
    const lines: SubtitleLine[] = [
      {
        id: 1,
        start: 5,
        end: 8,
        text: "100 200",
        words: [
          { w: "100", start: 6.0, end: 6.2 },
          { w: "200", start: 6.5, end: 6.7 },
        ],
      },
    ];
    const manual = [makeManual(5.0)];
    const sedang = planAutoSfx({
      lines,
      hookText: "",
      hookEnabled: false,
      density: "sedang",
      manual,
      duration: 10,
      languageOf: () => "id",
      available: () => true,
      newId: counter(),
    });
    expect(sedang.items).toEqual([]);
    expect(sedang.candidates).toBe(2);

    const ramai = planAutoSfx({
      lines,
      hookText: "",
      hookEnabled: false,
      density: "ramai",
      manual,
      duration: 10,
      languageOf: () => "id",
      available: () => true,
      newId: counter(),
    });
    expect(ramai.items.map((i) => i.start)).toEqual([6.5]);
  });

  it("uses line start for approx words, skips hook words on no-space languages, is deterministic, and respects cap 60", () => {
    const approxLine: SubtitleLine = {
      id: 1,
      start: 2.0,
      end: 5.0,
      text: "harga 99",
      words: [
        { w: "harga", start: 2.0, end: 3.0, approx: true },
        { w: "99", start: 4.5, end: 5.0, approx: true },
      ],
    };
    const zhLine: SubtitleLine = {
      id: 2,
      start: 10.0,
      end: 12.0,
      text: "成功秘密",
      words: [],
    };
    const opts = {
      lines: [approxLine, zhLine],
      hookText: "成功秘密",
      hookEnabled: false,
      density: "ramai" as const,
      manual: [],
      duration: 20,
      languageOf: (l: SubtitleLine) => (l.id === 2 ? "zh" : "id"),
      available: () => true,
    };
    const r1 = planAutoSfx({ ...opts, newId: counter() });
    const r2 = planAutoSfx({ ...opts, newId: counter() });
    expect(r1).toEqual(r2);
    expect(r1.items).toHaveLength(1);
    expect(r1.items[0].start).toBe(2.0);
    expect(r1.items[0].sound_id).toBe("ding");

    const manualFull = Array.from({ length: MAX_SFX - 1 }, (_, i) => makeManual(i * 0.1, `m-${i}`));
    const capped = planAutoSfx({
      lines: [
        { id: 1, start: 10, end: 11, text: "10", words: [] },
        { id: 2, start: 15, end: 16, text: "20", words: [] },
      ],
      hookText: "",
      hookEnabled: false,
      density: "ramai",
      manual: manualFull,
      duration: 30,
      languageOf: () => "id",
      available: () => true,
      newId: counter(),
    });
    expect(capped.items).toHaveLength(1);
  });
});
