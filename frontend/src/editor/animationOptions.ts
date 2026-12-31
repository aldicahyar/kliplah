import type { CaptionAnimation } from "../api/clips";
import type { SubtitleMode } from "../lib/clipPreview";
import {
  ACTIVE_TYPES,
  IN_TYPES,
  OUT_TYPES,
  WORD_TYPES,
} from "./textAnimation";

export const ANIMATION_LABELS: Record<string, string> = {
  none: "Tanpa",
  pop: "Pop",
  bounce: "Pantul",
  fade: "Muncul pelan",
  rise: "Naik",
  drop: "Turun",
  slide_left: "Geser kiri",
  slide_right: "Geser kanan",
  zoom: "Zoom",
  blur: "Blur",
  typewriter: "Ngetik",
  wiggle: "Goyang",
  sweep: "Sapu",
  dim: "Sorot redup",
};

export const OUT_ANIMATION_LABELS: Record<string, string> = {
  ...ANIMATION_LABELS,
  fade: "Pudar",
};

export const CAPTION_MODE_OPTIONS: ReadonlyArray<{
  value: "none" | "word" | "active";
  label: string;
}> = [
  { value: "none", label: "Tanpa animasi" },
  { value: "word", label: "Per kata" },
  { value: "active", label: "Kata aktif" },
];

export const SUBTITLE_MODE_OPTIONS: ReadonlyArray<{
  value: SubtitleMode;
  label: string;
}> = [
  { value: "line", label: "Per baris" },
  { value: "highlight_word", label: "Sorot kata" },
  { value: "keyword", label: "Kata kunci" },
];

export const LINE_ANIMATION_OPTIONS: ReadonlyArray<{
  value: "inherit" | "none" | "word" | "active";
  label: string;
}> = [{ value: "inherit", label: "Ikuti klip" }, ...CAPTION_MODE_OPTIONS];

/** Keywords stay in place, so no word can get the motion of the spoken one. */
export function animationOptionsFor<T extends { value: string }>(
  options: readonly T[],
  mode: SubtitleMode,
): readonly T[] {
  return mode === "keyword" ? options.filter((option) => option.value !== "active") : options;
}

export const WORD_TYPE_OPTIONS = WORD_TYPES.map((value) => ({
  value,
  label: ANIMATION_LABELS[value] ?? value,
}));

export const ACTIVE_TYPE_OPTIONS = ACTIVE_TYPES.map((value) => ({
  value,
  label: ANIMATION_LABELS[value] ?? value,
}));

export const IN_TYPE_OPTIONS = IN_TYPES.map((value) => ({
  value,
  label: ANIMATION_LABELS[value] ?? value,
}));

export const NEW_IN_TYPES = IN_TYPES.filter((value) => value !== "typewriter");

export const NEW_IN_TYPE_OPTIONS = NEW_IN_TYPES.map((value) => ({
  value,
  label: ANIMATION_LABELS[value] ?? value,
}));

export const OUT_TYPE_OPTIONS = OUT_TYPES.map((value) => ({
  value,
  label: OUT_ANIMATION_LABELS[value] ?? value,
}));

export function coerceCaptionAnimation(
  mode: "none" | "word" | "active",
  type: string,
): CaptionAnimation {
  if (mode === "word") {
    return { mode, type: WORD_TYPES.includes(type) ? type : "pop" };
  }
  if (mode === "active") {
    return { mode, type: ACTIVE_TYPES.includes(type) ? type : "pop" };
  }
  const valid = WORD_TYPES.includes(type) || ACTIVE_TYPES.includes(type);
  return { mode: "none", type: valid ? type : "pop" };
}
