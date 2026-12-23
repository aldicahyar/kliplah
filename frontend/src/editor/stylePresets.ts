import { isRecord } from "../lib/overlayEdit";

/** Same rules as `deep_merge` in backend/app/domain/style.py: objects merge, anything else replaces. */
export function applyPresetToStyle(
  style: Record<string, unknown>,
  presetStyle: Record<string, unknown>,
): Record<string, unknown> {
  const result = structuredClone(style);
  for (const [key, value] of Object.entries(presetStyle)) {
    const current = result[key];
    result[key] =
      isRecord(value) && isRecord(current)
        ? applyPresetToStyle(current, value)
        : structuredClone(value);
  }
  return result;
}

/** True while the style still holds every value the preset sets. */
export function isPresetActive(
  style: Record<string, unknown>,
  presetStyle: Record<string, unknown>,
): boolean {
  return Object.entries(presetStyle).every(([key, value]) => {
    const current = style[key];
    return isRecord(value) ? isRecord(current) && isPresetActive(current, value) : current === value;
  });
}

export function presetWordsPerLine(presetStyle: Record<string, unknown>): number | null {
  const subtitle = presetStyle.subtitle;
  const words = isRecord(subtitle) ? subtitle.words_per_line : null;
  return typeof words === "number" && Number.isInteger(words) && words >= 1 ? words : null;
}
