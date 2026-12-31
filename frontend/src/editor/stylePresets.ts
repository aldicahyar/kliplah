import { isRecord } from "../lib/overlayEdit";
import { deepEqual } from "./doc";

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

function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

/** True while the style still holds every value the preset sets; an older style lacks keys that are empty now. */
export function isPresetActive(
  style: Record<string, unknown>,
  presetStyle: Record<string, unknown>,
): boolean {
  return Object.entries(presetStyle).every(([key, value]) => {
    const current = style[key];
    if (isRecord(value)) return isRecord(current) && isPresetActive(current, value);
    return isEmptyValue(value) ? isEmptyValue(current) : deepEqual(current, value);
  });
}

export function presetWordsPerLine(presetStyle: Record<string, unknown>): number | null {
  const subtitle = presetStyle.subtitle;
  const words = isRecord(subtitle) ? subtitle.words_per_line : null;
  return typeof words === "number" && Number.isInteger(words) && words >= 1 ? words : null;
}
