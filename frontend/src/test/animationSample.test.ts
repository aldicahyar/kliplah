import { describe, expect, it } from "vitest";
import {
  CAPTION_MODE_OPTIONS,
  LINE_ANIMATION_OPTIONS,
  SUBTITLE_MODE_OPTIONS,
} from "../editor/animationOptions";
import { normalizeLine } from "../editor/captionLayout";
import {
  SAMPLE_FONT_PX,
  SAMPLE_MAX_TEXT_PX,
  SAMPLE_MIN_TEXT_PX,
  SAMPLE_OBJECT_PX,
  buildSampleLine,
  loopTime,
  sampleObjectOverlay,
  sampleObjectStageHeightPx,
  sampleOverlayText,
  sampleSourceText,
  sampleStageHeightPx,
  sampleText,
  stillCaptionTime,
  stillInOutElapsed,
} from "../editor/picker/animationSample";
import { duration, fitInOut } from "../editor/textAnimation";
import type { Overlay } from "../lib/overlayEdit";

describe("animation sample data", () => {
  it("sampleText falls back and handles no-space languages", () => {
    expect(sampleText("  ", "id", "Contoh hook")).toBe("Contoh hook");
    expect(sampleText("satu dua tiga empat", "id", "x")).toBe("satu dua tiga");
    expect(sampleText("こんにちは", "ja", "x")).toBe("こんに");
  });

  it("sampleOverlayText splits on spaces even when the video language has none", () => {
    expect(sampleOverlayText("Rahasia sukses besar hari ini", "ja", "x")).toBe("Rahasia sukses besar");
    expect(sampleOverlayText("成功の秘密", "ja", "x")).toBe("成功の");
    expect(sampleOverlayText(" ", "ja", "Contoh hook")).toBe("Contoh hook");
  });

  it("sampleSourceText uses original text in original mode", () => {
    const line = { id: 1, start: 0, end: 1, text: "halo", text_original: "hello" };
    expect(sampleSourceText(line, "original")).toBe("hello");
    expect(sampleSourceText(line, "bilingual")).toBe("halo");
    expect(sampleSourceText({ ...line, text_original: null }, "original")).toBe("halo");
    expect(sampleSourceText(null, "target")).toBe("");
  });

  it("buildSampleLine times words 0.45 s apart and ends at 1.8 s", () => {
    const line = buildSampleLine("a b c", "id");
    expect(line.words?.map((w) => [w.w, w.start, w.end])).toEqual([
      ["a", 0, 0.45],
      ["b", 0.45, 0.9],
      ["c", 0.9, 1.8],
    ]);
    expect(line.end).toBe(1.8);
    const norm = normalizeLine(line, { uppercase: false, languageMode: "target", language: "id" });
    expect(norm.edited).toBe(false);
  });

  it("loopTime wraps at 2.6 s", () => {
    expect(loopTime(2.7)).toBeCloseTo(0.1, 6);
  });

  it("stillCaptionTime puts the second word at half its animation", () => {
    const d = duration("word", "rise", { chars: 3 });
    expect(stillCaptionTime({ mode: "word", type: "rise" }, 3)).toBeCloseTo(0.45 + d / 2, 6);
    expect(stillCaptionTime({ mode: "active", type: "sweep" }, 3)).toBeCloseTo(0.675, 6);
    expect(stillCaptionTime({ mode: "active", type: "dim" }, 3)).toBeCloseTo(0.675, 6);
    expect(stillCaptionTime({ mode: "none", type: "pop" }, 3)).toBeCloseTo(0.675, 6);
  });

  it("stillInOutElapsed is half of the in or out motion", () => {
    const [dIn] = fitInOut(1.8, "zoom", "none", 5);
    expect(stillInOutElapsed("in", "zoom", 5)).toBeCloseTo(dIn / 2, 6);
    const [, dOut] = fitInOut(1.8, "none", "fade", 0);
    expect(stillInOutElapsed("out", "fade", 0)).toBeCloseTo(1.8 - dOut / 2, 6);
  });

  it("sampleStageHeightPx targets the sample font but shrinks for wide text", () => {
    expect((4 / 100) * sampleStageHeightPx(4, 100)).toBeCloseTo(SAMPLE_FONT_PX, 6);
    const wide = sampleStageHeightPx(4, 900);
    expect((900 / 1920) * wide).toBeCloseTo(SAMPLE_MAX_TEXT_PX, 6);
    const boxed = sampleStageHeightPx(4, 900, 10);
    expect((900 / 1920) * boxed + 2 * 10).toBeCloseTo(SAMPLE_MAX_TEXT_PX, 6);
    const hugePadding = sampleStageHeightPx(4, 900, 500);
    expect((900 / 1920) * hugePadding).toBeCloseTo(SAMPLE_MIN_TEXT_PX, 6);
  });

  it("sampleObjectStageHeightPx fits the longest side", () => {
    expect((320 / 1920) * sampleObjectStageHeightPx(160, 320)).toBeCloseTo(SAMPLE_OBJECT_PX, 6);
    expect((1000 / 1920) * sampleObjectStageHeightPx(1000, 100)).toBeCloseTo(SAMPLE_OBJECT_PX, 6);
  });

  it("sampleObjectOverlay centres a copy, sets the animation, and drops keyframes", () => {
    const overlay: Overlay = {
      id: "s1",
      type: "sticker",
      start: 4,
      end: 9,
      x: 0.2,
      y: 0.8,
      rotation: 15,
      style: { size: 200, opacity: 0.5, keyframes: [{ t: 0 }], animation: { in: "fade", out: "fade" } },
    };
    const before = structuredClone(overlay);
    const sample = sampleObjectOverlay(overlay, "in", "pop");
    expect(sample).toMatchObject({ start: 0, end: 1.8, x: 0.5, y: 0.5, rotation: 15 });
    expect(sample.style).toEqual({ size: 200, opacity: 0.5, animation: { in: "pop", out: "none" } });
    expect(sampleObjectOverlay(overlay, "out", "zoom").style.animation).toEqual({ in: "none", out: "zoom" });
    expect(overlay).toEqual(before);
  });

  it("option lists come from one place", () => {
    expect(SUBTITLE_MODE_OPTIONS.map((o) => o.label)).toEqual(["Per baris", "Sorot kata", "Kata kunci"]);
    expect(LINE_ANIMATION_OPTIONS[0]).toEqual({ value: "inherit", label: "Ikuti klip" });
    expect(LINE_ANIMATION_OPTIONS.slice(1)).toEqual(CAPTION_MODE_OPTIONS);
  });
});
