import { describe, expect, it } from "vitest";
import coverCases from "../../../shared/cover_cases.json";
import {
  COVER_TABLE, applyCoverAction, coverState, coverWords, frameTime, withBase, withText,
  type CardCoverSpec, type ClassicCoverSpec, type CoverBase,
} from "../editor/cover/coverDoc";

const FRAME: CoverBase = { kind: "frame", project_id: "p", source_t: 12, zoom: 1 };
const COVER = withBase(null, FRAME);
const cover = (changes: Partial<ClassicCoverSpec>): ClassicCoverSpec => ({ ...COVER, ...changes });

const cardCover = (pictures: CoverBase[], preset: CardCoverSpec["preset"] = "belah_dua"): CardCoverSpec => ({
  kind: "kartu", preset, pictures, text: "JUDUL", small_text: "", show_logo: false, first_frame: false,
});

describe("cover state", () => {
  it.each(coverCases.cases)("$name", ({ cover: raw, pieces, state }) => {
    const base = raw?.base;
    const spec =
      base === undefined
        ? null
        : withBase(
            null,
            "asset_id" in base
              ? { kind: "asset", asset_id: String(base.asset_id), zoom: 1 }
              : { kind: "frame", project_id: String(base.project_id), source_t: Number(base.source_t), zoom: 1 },
          );
    expect(coverState(spec, pieces)).toBe(state);
  });
});

describe("frame time", () => {
  const PIECES = [
    { project_id: "p", start: 10, end: 20 },
    { project_id: "q", start: 0, end: 5 },
    { project_id: "p", start: 20, end: 30 },
  ];

  it.each([
    ["in the first piece", 12.5, 2.5],
    ["on the cut, where the later piece starts", 20, 15],
    ["at the very end", 30, 25],
    ["trimmed away", 35, null],
  ])("%s", (_name, source_t, time) => {
    expect(frameTime({ project_id: "p", source_t }, PIECES)).toBe(time);
  });
});

describe("cover table", () => {
  it("has every font and layout of the shared table, with their labels", () => {
    expect(COVER_TABLE.fonts).toHaveLength(6);
    expect(COVER_TABLE.layouts).toEqual([
      { id: "bawah", label: "Bawah" },
      { id: "atas", label: "Atas" },
      { id: "bawah_kecil_atas", label: "Bawah, teks kecil di atas" },
    ]);
    expect(COVER_TABLE.limits).toMatchObject({ text: 40, small_text: 50, dim: [0, 60], zoom: [1, 3] });
  });
});

describe("withBase", () => {
  it("starts a new cover with the shared defaults", () => {
    expect(COVER).toEqual({
      base: FRAME, text: "", small_text: "", layout: "bawah", font_family: "Anton", uppercase: true,
      accent_color: null, accent_word: null, dim: 25, show_source_label: false, show_logo: false, first_frame: false,
    });
  });

  it("keeps words and look when the picture changes", () => {
    const old = cover({ text: "PIKIR", dim: 40, first_frame: true });
    const own: CoverBase = { kind: "asset", asset_id: "g1", zoom: 1 };
    expect(withBase(old, own)).toEqual({ ...old, base: own });
  });
});

describe("words", () => {
  it.each([
    ["", []],
    ["  ", []],
    [" PIKIR  TIGA\tKALI ", ["PIKIR", "TIGA", "KALI"]],
  ])("splits %j", (text, words) => {
    expect(coverWords(text)).toEqual(words);
  });

  it.each([
    ["the word itself is being edited", "PIKIR TIGA KALI", 1, "PIKIR EMPAT KALI", 1],
    ["a word is put in front", "PIKIR TIGA KALI", 1, "AYO PIKIR TIGA KALI", 2],
    ["another letter case", "PIKIR TIGA KALI", 1, "ayo pikir tiga kali", 2],
    ["the word is gone", "PIKIR TIGA KALI", 1, "PIKIR KALI", null],
    ["the nearest of two equal words", "A B C B", 3, "A A B C B", 4],
    ["everything is gone", "PIKIR TIGA KALI", 0, "", null],
    ["another text with as many words", "PIKIR TIGA KALI", 1, "HARGA BERAS NAIK", null],
    ["the same words in another order", "PIKIR TIGA KALI", 1, "KALI PIKIR TIGA", 2],
    ["another word is being edited", "PIKIR TIGA KALI", 1, "PIKIR TIGA KA", 1],
    ["another text that keeps the word in its place", "PIKIR TIGA KALI", 1, "CUMA TIGA HARI", 1],
    ["an accent that was already out of range", "PIKIR", 4, "PIKIR TIGA", null],
    ["no accent", "PIKIR", null, "PIKIR TIGA", null],
  ])("accent follows its word: %s", (_name, before, accent, after, expected) => {
    expect(withText(cover({ text: before, accent_word: accent, accent_color: "#FFD400" }), after)).toEqual(
      cover({ text: after, accent_word: expected, accent_color: "#FFD400" }),
    );
  });
});

describe("card covers in coverDoc", () => {
  const PIECES = [{ project_id: "p", start: 10, end: 20 }];
  const VALID: CoverBase = { kind: "frame", project_id: "p", source_t: 12, zoom: 1 };
  const TRIMMED: CoverBase = { kind: "frame", project_id: "p", source_t: 25, zoom: 1 };

  it("reports coverState across every picture of a card cover", () => {
    expect(coverState(cardCover([], "polos_warna"), PIECES)).toBe("ok");
    expect(coverState(cardCover([VALID, { ...VALID, source_t: 15 }]), PIECES)).toBe("ok");
    expect(coverState(cardCover([VALID, TRIMMED]), PIECES)).toBe("needs_frame");
  });

  it("treats classic actions as no-ops on a card cover", () => {
    const card = cardCover([VALID, { ...VALID, source_t: 15 }]);
    expect(applyCoverAction(card, { type: "setCoverBase", base: { kind: "asset", asset_id: "a1", zoom: 1 } })).toBe(card);
    expect(applyCoverAction(card, { type: "patchCover", patch: { dim: 40 } })).toBe(card);
    expect(applyCoverAction(card, { type: "patchCoverBase", patch: { zoom: 2 } })).toBe(card);
  });

  it("treats card actions as no-ops on classic covers and null, and applies them to card covers", () => {
    const action = { type: "patchCardCover" as const, patch: { text: "BARU" } };
    expect(applyCoverAction(COVER, action)).toBe(COVER);
    expect(applyCoverAction(null, action)).toBeNull();
    const card = cardCover([VALID]);
    expect(applyCoverAction(card, action)).toEqual({ ...card, text: "BARU" });
  });
});
