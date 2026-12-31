import { afterEach, describe, expect, it, vi } from "vitest";
import { randomCard, suggestCard } from "../api/bumper";
import { BUMPER_TABLE, type CardBumper } from "../editor/bumper/bumperDoc";
import {
  applyCardCoverAction,
  cardBumperToCover,
  cardCoverToBumper,
  isCardCover,
  isCardCoverPresetAllowed,
} from "../editor/cover/coverCard";
import { withBase, type CardCoverSpec, type CoverBase } from "../editor/cover/coverDoc";

const FRAME_ONE: CoverBase = { kind: "frame", project_id: "p1", source_t: 12, zoom: 1 };
const FRAME_TWO: CoverBase = { kind: "frame", project_id: "p1", source_t: 18, zoom: 1.5 };
const ASSET: CoverBase = { kind: "asset", asset_id: "img1", zoom: 1 };

const CLASSIC_COVER = withBase(null, FRAME_ONE);

const CARD_COVER: CardCoverSpec = {
  kind: "kartu",
  preset: "belah_dua",
  pictures: [FRAME_ONE, FRAME_TWO],
  text: "PIKIR TIGA KALI",
  small_text: "Subjudul",
  font_family: "Anton",
  color: "#111111",
  accent_color: "#FFD21F",
  accent_word: 1,
  show_logo: true,
  first_frame: true,
};

const CARD_BUMPER: CardBumper = {
  kind: "kartu",
  duration: 2.5,
  transition: "potong",
  preset: "belah_dua",
  pictures: [FRAME_ONE, FRAME_TWO],
  text: "PIKIR TIGA KALI",
  small_text: "Subjudul",
  font_family: "Anton",
  color: "#111111",
  accent_color: "#FFD21F",
  accent_word: 1,
  show_logo: true,
  sound: { source: "builtin", sound_id: "pop", volume: 80 },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isCardCover", () => {
  it("distinguishes classic cover, card cover, and null", () => {
    expect(isCardCover(CARD_COVER)).toBe(true);
    expect(isCardCover(CLASSIC_COVER)).toBe(false);
    expect(isCardCover(null)).toBe(false);
  });
});

describe("isCardCoverPresetAllowed", () => {
  it.each(["foto_penuh", "belah_dua", "polos_warna", "polos_buram"] as const)(
    "allows intro preset %s",
    (preset) => {
      expect(isCardCoverPresetAllowed(preset)).toBe(true);
    },
  );

  it.each(["tonton_lengkap", "part_dua", "kumpulan_momen"] as const)(
    "rejects outro-only preset %s",
    (preset) => {
      expect(isCardCoverPresetAllowed(preset)).toBe(false);
    },
  );
});

describe("cardBumperToCover and cardCoverToBumper", () => {
  it("drops duration, transition, and sound and injects first_frame", () => {
    const converted = cardBumperToCover(CARD_BUMPER, true);
    expect(converted).toEqual(CARD_COVER);
    expect(converted).not.toHaveProperty("duration");
    expect(converted).not.toHaveProperty("transition");
    expect(converted).not.toHaveProperty("sound");
    expect(cardBumperToCover(CARD_BUMPER, false).first_frame).toBe(false);
  });

  it("normalizes omitted optional style fields to null", () => {
    const minimal: CardBumper = {
      kind: "kartu",
      duration: 2,
      transition: "fade",
      preset: "polos_warna",
      pictures: [],
      text: "Judul",
      small_text: "",
      show_logo: false,
    };
    expect(cardBumperToCover(minimal, false)).toEqual({
      kind: "kartu",
      preset: "polos_warna",
      pictures: [],
      text: "Judul",
      small_text: "",
      font_family: null,
      color: null,
      accent_color: null,
      accent_word: null,
      show_logo: false,
      first_frame: false,
    });
  });

  it.each(["tonton_lengkap", "part_dua", "kumpulan_momen"] as const)(
    "throws on outro-only preset %s",
    (preset) => {
      expect(() => cardBumperToCover({ ...CARD_BUMPER, preset }, false)).toThrow();
    },
  );

  it("converts card cover back to card bumper with default intro timing and no sound", () => {
    const bumper = cardCoverToBumper(CARD_COVER);
    expect(bumper).toEqual({
      kind: "kartu",
      preset: "belah_dua",
      pictures: [FRAME_ONE, FRAME_TWO],
      text: "PIKIR TIGA KALI",
      small_text: "Subjudul",
      font_family: "Anton",
      color: "#111111",
      accent_color: "#FFD21F",
      accent_word: 1,
      show_logo: true,
      duration: BUMPER_TABLE.defaults.duration.intro,
      transition: BUMPER_TABLE.defaults.transition,
      sound: null,
    });
    expect(bumper).not.toHaveProperty("first_frame");
  });
});

describe("applyCardCoverAction", () => {
  it("updates accent_word via followedAccent when text changes", () => {
    const shifted = applyCardCoverAction(CARD_COVER, {
      type: "patchCardCover",
      patch: { text: "AYO PIKIR TIGA KALI" },
    });
    expect(shifted.accent_word).toBe(2);

    const removed = applyCardCoverAction(CARD_COVER, {
      type: "patchCardCover",
      patch: { text: "PIKIR KALI" },
    });
    expect(removed.accent_word).toBeNull();

    const explicit = applyCardCoverAction(CARD_COVER, {
      type: "patchCardCover",
      patch: { text: "AYO PIKIR TIGA KALI", accent_word: 0 },
    });
    expect(explicit.accent_word).toBe(0);
  });

  it("keeps accent_word untouched when patching non-text fields", () => {
    const next = applyCardCoverAction(CARD_COVER, {
      type: "patchCardCover",
      patch: { show_logo: false, first_frame: false },
    });
    expect(next).toMatchObject({ accent_word: 1, show_logo: false, first_frame: false });
  });

  it("patches or replaces only the picture at the given index", () => {
    const patched = applyCardCoverAction(CARD_COVER, {
      type: "patchCardCoverPicture",
      index: 1,
      patch: { x: 0.25, zoom: 2 },
    });
    expect(patched.pictures).toEqual([FRAME_ONE, { ...FRAME_TWO, x: 0.25, zoom: 2 }]);

    const replaced = applyCardCoverAction(CARD_COVER, {
      type: "setCardCoverPicture",
      index: 0,
      base: ASSET,
    });
    expect(replaced.pictures).toEqual([ASSET, FRAME_TWO]);
  });

  it.each([-1, 2, 5, 0.5])("ignores out-of-range picture index %s", (index) => {
    expect(
      applyCardCoverAction(CARD_COVER, { type: "patchCardCoverPicture", index, patch: { zoom: 2 } }),
    ).toBe(CARD_COVER);
    expect(
      applyCardCoverAction(CARD_COVER, { type: "setCardCoverPicture", index, base: ASSET }),
    ).toBe(CARD_COVER);
  });
});

describe("bumper suggest/random in_clip_only", () => {
  it("sends in_clip_only only when true", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(CARD_BUMPER), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const { signal } = new AbortController();

    await suggestCard("c1", "intro", "foto_penuh", null, signal);
    await suggestCard("c1", "intro", "foto_penuh", null, signal, false);
    await suggestCard("c1", "intro", "foto_penuh", null, signal, true);
    await randomCard("c1", "intro", null, signal);
    await randomCard("c1", "intro", null, signal, false);
    await randomCard("c1", "intro", null, signal, true);

    expect(bodies).toEqual([
      { preset: "foto_penuh", current: null },
      { preset: "foto_penuh", current: null },
      { preset: "foto_penuh", current: null, in_clip_only: true },
      { current: null },
      { current: null },
      { current: null, in_clip_only: true },
    ]);
  });
});
