import type { CaptionAnimation, SubtitleLine } from "../../api/clips";
import type { Overlay } from "../../lib/overlayEdit";
import { glueForLanguage, tokenizeText } from "../captionLayout";
import { CANVAS_H } from "../stageGeometry";
import { duration, fitInOut } from "../textAnimation";

export const SAMPLE_WORD_COUNT = 3;
export const SAMPLE_WORD_STEP_S = 0.45;
export const SAMPLE_LINE_END_S = 1.8;
/** Longer than the line so the end state stays visible before the sample restarts. */
export const SAMPLE_LOOP_S = 2.6;
export const SAMPLE_FONT_PX = 16;
/** Widest sample text; leaves room in a ~190 px tile for zoom and slide motion. */
export const SAMPLE_MAX_TEXT_PX = 150;
/** Stored box padding has no upper limit; the text must stay visible next to a huge one. */
export const SAMPLE_MIN_TEXT_PX = 60;
export const SAMPLE_OBJECT_PX = 56;

export type SampleDirection = "in" | "out";
export type SubtitleLanguageMode = "target" | "bilingual" | "original";

/** The text the preview shows for a line; the second bilingual row is left out of samples. */
export function sampleSourceText(
  line: SubtitleLine | null,
  languageMode: SubtitleLanguageMode,
): string {
  if (!line) return "";
  if (languageMode === "original" && line.text_original?.trim()) return line.text_original;
  return line.text;
}

export function sampleText(text: string, language: string | null, fallback: string): string {
  const tokens = tokenizeText(text, language).slice(0, SAMPLE_WORD_COUNT);
  return tokens.length > 0 ? tokens.join(glueForLanguage(language)) : fallback;
}

/**
 * Hooks and labels may be written in another language than the video, so spaces in the text decide
 * how it is split; the video language only matters for text without any.
 */
export function sampleOverlayText(text: string, language: string | null, fallback: string): string {
  return sampleText(text, /\s/.test(text.trim()) ? null : language, fallback);
}

/** A line with made-up word times, so every tile runs on the same clock. */
export function buildSampleLine(text: string, language: string | null): SubtitleLine {
  const tokens = tokenizeText(text, language);
  return {
    id: 0,
    start: 0,
    end: SAMPLE_LINE_END_S,
    text,
    edited: false,
    words: tokens.map((w, i) => ({
      w,
      start: i * SAMPLE_WORD_STEP_S,
      end: i + 1 < tokens.length ? (i + 1) * SAMPLE_WORD_STEP_S : SAMPLE_LINE_END_S,
    })),
  };
}

export function loopTime(elapsedS: number): number {
  return elapsedS % SAMPLE_LOOP_S;
}

/** Reduced motion: first word done, second word halfway through its motion, third not started. */
export function stillCaptionTime(animation: CaptionAnimation, secondWordChars: number): number {
  const { mode, type } = animation;
  let motionS = SAMPLE_WORD_STEP_S;
  if (mode === "word") {
    motionS = duration("word", type, { chars: secondWordChars, gap: SAMPLE_WORD_STEP_S });
  } else if (mode === "active" && type !== "dim") {
    motionS = duration("active", type, { gap: SAMPLE_WORD_STEP_S });
  }
  return SAMPLE_WORD_STEP_S + motionS / 2;
}

/** Reduced motion: halfway through the in or out motion. */
export function stillInOutElapsed(
  direction: SampleDirection,
  type: string,
  charCount: number,
): number {
  if (direction === "in") {
    const [inS] = fitInOut(SAMPLE_LINE_END_S, type, "none", charCount);
    return inS / 2;
  }
  const [, outS] = fitInOut(SAMPLE_LINE_END_S, "none", type);
  return SAMPLE_LINE_END_S - outS / 2;
}

/**
 * Height of the miniature 9:16 stage a text sample is drawn on. Everything on it is sized in cqh,
 * so motion shrinks with the text exactly as on the 1080x1920 canvas.
 */
export function sampleStageHeightPx(
  fontPct: number,
  textWidthCanvasPx: number,
  boxPaddingPx = 0,
): number {
  const byFont = (SAMPLE_FONT_PX * 100) / fontPct;
  // Box padding is in screen px, so it does not shrink with the stage.
  const maxTextPx = Math.max(SAMPLE_MIN_TEXT_PX, SAMPLE_MAX_TEXT_PX - 2 * boxPaddingPx);
  const byWidth = (maxTextPx * CANVAS_H) / Math.max(1, textWidthCanvasPx);
  return Math.min(byFont, byWidth);
}

export function sampleObjectStageHeightPx(widthCanvasPx: number, heightCanvasPx: number): number {
  return (SAMPLE_OBJECT_PX * CANVAS_H) / Math.max(1, widthCanvasPx, heightCanvasPx);
}

/** Copy of a sticker or shape, centred and timed for a tile. Keyframes would move it off the tile. */
export function sampleObjectOverlay(
  overlay: Overlay,
  direction: SampleDirection,
  type: string,
): Overlay {
  const { keyframes: _keyframes, ...style } = overlay.style;
  return {
    ...overlay,
    start: 0,
    end: SAMPLE_LINE_END_S,
    x: 0.5,
    y: 0.5,
    style: {
      ...style,
      animation: direction === "in" ? { in: type, out: "none" } : { in: "none", out: type },
    },
  };
}
