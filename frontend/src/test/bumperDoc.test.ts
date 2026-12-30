import { describe, expect, it } from "vitest";
import cases from "../../../shared/bumper_cases.json";
import fonts from "../../../shared/fonts.json";
import {
  applyBumperAction, BUMPER_TABLE, CARD_FONTS, hasCardOutro, isBumperAt, presetsFor, teaserStart, totalSummary, type Bumpers,
  type TeaserBumper,
} from "../editor/bumper/bumperDoc";
import { CARD, FRAME, TEASER, VIDEO } from "./bumperHelpers";

const INTRO: Bumpers = { intro: CARD, outro: null };

describe("the shared table", () => {
  it("has twelve intro and three outro designs, and two plain ones for both", () => {
    expect(BUMPER_TABLE.presets).toHaveLength(17);
    expect(presetsFor("intro")).toHaveLength(14);
    expect(presetsFor("outro").map((preset) => preset.id)).toEqual([
      "tonton_lengkap", "part_dua", "kumpulan_momen", "polos_warna", "polos_buram",
    ]);
  });
});

describe("the fonts of a card", () => {
  it("are those of the shared catalog that a user can pick", () => {
    expect(CARD_FONTS).toEqual(fonts.filter((font) => !font.fallback).map((font) => font.family));
  });
});

describe("applyBumperAction", () => {
  it("sets and removes one position without touching the other", () => {
    const both = applyBumperAction(INTRO, { type: "setBumper", position: "outro", bumper: VIDEO });
    expect(both).toEqual({ intro: CARD, outro: VIDEO });
    expect(applyBumperAction(both, { type: "setBumper", position: "intro", bumper: null })).toEqual({ intro: null, outro: VIDEO });
  });

  it("is null when nothing is left", () => {
    expect(applyBumperAction(INTRO, { type: "setBumper", position: "intro", bumper: null })).toBeNull();
    expect(applyBumperAction(null, { type: "setBumper", position: "outro", bumper: null })).toBeNull();
  });

  it("has no teaser after the clip", () => {
    expect(isBumperAt(TEASER, "outro")).toBe(false);
    expect(applyBumperAction(INTRO, { type: "setBumper", position: "outro", bumper: TEASER })).toBe(INTRO);
  });

  it("patches only a bumper of the same kind", () => {
    const longer = applyBumperAction(INTRO, { type: "patchBumper", position: "intro", patch: { kind: "kartu", duration: 1.5 } });
    expect(longer?.intro).toEqual({ ...CARD, duration: 1.5 });
    expect(applyBumperAction(INTRO, { type: "patchBumper", position: "intro", patch: { kind: "video", volume: 5 } })).toBe(INTRO);
    expect(applyBumperAction(INTRO, { type: "patchBumper", position: "outro", patch: { kind: "kartu", text: "x" } })).toBe(INTRO);
    expect(applyBumperAction(null, { type: "patchBumper", position: "intro", patch: { kind: "kartu", text: "x" } })).toBeNull();
  });

  it("keeps the accent on its word", () => {
    const accented: Bumpers = { intro: { ...CARD, text: "PIKIR TIGA", accent_word: 1 }, outro: null };
    const after = applyBumperAction(accented, {
      type: "patchBumper", position: "intro", patch: { kind: "kartu", text: "AYO PIKIR TIGA" },
    });
    expect(after?.intro).toMatchObject({ text: "AYO PIKIR TIGA", accent_word: 2 });
  });

  it("moves or replaces one picture", () => {
    const two: Bumpers = { intro: { ...CARD, preset: "belah_dua", pictures: [FRAME, { ...FRAME, source_t: 20 }] }, outro: null };
    const moved = applyBumperAction(two, { type: "patchBumperPicture", position: "intro", index: 1, patch: { zoom: 2 } });
    expect(moved?.intro).toMatchObject({ pictures: [FRAME, { ...FRAME, source_t: 20, zoom: 2 }] });
    const base = { kind: "asset", asset_id: "g1", x: null, focus_y: null, zoom: 1 } as const;
    const replaced = applyBumperAction(two, { type: "setBumperPicture", position: "intro", index: 0, base });
    expect(replaced?.intro).toMatchObject({ pictures: [base, { ...FRAME, source_t: 20 }] });
    expect(applyBumperAction(two, { type: "setBumperPicture", position: "intro", index: 2, base })).toBe(two);
    expect(applyBumperAction({ intro: VIDEO }, { type: "setBumperPicture", position: "intro", index: 0, base })?.intro).toBe(VIDEO);
  });
});

describe("teaserStart", () => {
  it.each(cases.teaser_start)("$name", ({ spec, pieces, start }) => {
    const teaser: TeaserBumper = { ...spec, kind: "cuplikan", transition: "fade" };
    const found = teaserStart(teaser, pieces);
    if (start === null) expect(found).toBeNull();
    else expect(found).toBeCloseTo(start, 3);
  });
});

describe("hasCardOutro", () => {
  it("is only true for a card", () => {
    expect(hasCardOutro({ intro: CARD, outro: CARD })).toBe(true);
    expect(hasCardOutro({ intro: CARD, outro: VIDEO })).toBe(false);
    expect(hasCardOutro(null)).toBe(false);
  });
});

describe("totalSummary", () => {
  it("adds up only what there is", () => {
    expect(totalSummary(45.3, null)).toBeNull();
    expect(totalSummary(45.3, { intro: null, outro: null })).toBeNull();
    expect(totalSummary(45.3, { intro: CARD, outro: { ...VIDEO, duration: 3 } })).toEqual({
      text: "Intro 2,0 dtk + klip 45,3 dtk + outro 3,0 dtk = 50,3 dtk", warn: false,
    });
    expect(totalSummary(45.3, { outro: { ...VIDEO, duration: 3 } })?.text).toBe("Klip 45,3 dtk + outro 3,0 dtk = 48,3 dtk");
  });

  it("warns when the bumpers are what makes it longer than a minute", () => {
    expect(totalSummary(59, INTRO)?.warn).toBe(true);
    expect(totalSummary(58, INTRO)?.warn).toBe(false);
    expect(totalSummary(61, INTRO)?.warn).toBe(false);
  });
});
