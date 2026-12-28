import {
  DEFAULT_CANVAS,
  captionMaxWidth,
  roundHalfUp,
  type OutputCanvas,
} from "../editor/canvas";
import { roundHalfToEven } from "./roundHalfToEven";

export const HOOK_BASE_SIZE = 96;
export const HOOK_MAX_CHARS_PER_LINE = 18;

const ZERO_WIDTH = new Set(["\u200d", "\ufe0f", "\ufe0e"]);
const BMP_EMOJI_POINTS = new Set([
  0x231a, 0x231b, 0x23f0, 0x23f3, 0x25fd, 0x25fe, 0x2b50, 0x2b55,
]);
const COMBINING_MARK_RE = /^[\p{Mn}\p{Me}]$/u;

function isWideCodepoint(cp: number): boolean {
  return (
    (0x1100 <= cp && cp <= 0x11ff) ||
    (0x3130 <= cp && cp <= 0x318f) ||
    (0xa960 <= cp && cp <= 0xa97f) ||
    (0xac00 <= cp && cp <= 0xd7af) ||
    (0xd7b0 <= cp && cp <= 0xd7ff) ||
    (0x3040 <= cp && cp <= 0x30ff) ||
    (0x31f0 <= cp && cp <= 0x31ff) ||
    (0xff65 <= cp && cp <= 0xff9f) ||
    (0x1aff0 <= cp && cp <= 0x1b16f) ||
    (0x3400 <= cp && cp <= 0x4dbf) ||
    (0x4e00 <= cp && cp <= 0x9fff) ||
    (0xf900 <= cp && cp <= 0xfaff) ||
    (0x20000 <= cp && cp <= 0x2a6df) ||
    (0x2a700 <= cp && cp <= 0x2ee5f) ||
    (0x2f800 <= cp && cp <= 0x2fa1f) ||
    (0x30000 <= cp && cp <= 0x323af) ||
    (0x2600 <= cp && cp <= 0x27bf) ||
    (0x1f1e6 <= cp && cp <= 0x1f1ff) ||
    (0x1f300 <= cp && cp <= 0x1faff) ||
    (0x23e9 <= cp && cp <= 0x23ec) ||
    BMP_EMOJI_POINTS.has(cp)
  );
}

export function charWidth(ch: string): number {
  if (!ch) return 0;
  if (ZERO_WIDTH.has(ch) || COMBINING_MARK_RE.test(ch)) {
    return 0;
  }
  const cp = ch.codePointAt(0) ?? 0;
  return isWideCodepoint(cp) ? 2 : 1;
}

export function textWidth(text: string): number {
  let total = 0;
  for (const ch of text) {
    total += charWidth(ch);
  }
  return total;
}

function clusterUnits(token: string): Array<[string, number]> {
  const units: Array<[string, number]> = [];
  for (const ch of token) {
    const w = charWidth(ch);
    if (w === 0 && units.length > 0) {
      const last = units[units.length - 1];
      units[units.length - 1] = [last[0] + ch, last[1]];
    } else {
      units.push([ch, w]);
    }
  }
  return units;
}

export function hookMaxWidth(
  hookSize: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  const base =
    hookSize <= HOOK_BASE_SIZE
      ? HOOK_MAX_CHARS_PER_LINE
      : Math.max(1, roundHalfToEven((HOOK_MAX_CHARS_PER_LINE * HOOK_BASE_SIZE) / hookSize));
  return Math.max(
    1,
    roundHalfUp((base * captionMaxWidth(outputCanvas)) / captionMaxWidth(DEFAULT_CANVAS)),
  );
}

export function wrapText(text: string, maxWidth: number, sep = "\n"): string {
  if (maxWidth <= 0) {
    throw new Error("max_width must be positive");
  }
  const words = text.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = "";
  let lineW = 0;

  for (const word of words) {
    const w = textWidth(word);
    if (line && lineW + 1 + w <= maxWidth) {
      line = `${line} ${word}`;
      lineW += 1 + w;
      continue;
    }
    if (line) {
      out.push(line);
      line = "";
      lineW = 0;
    }
    if (w <= maxWidth) {
      line = word;
      lineW = w;
      continue;
    }
    for (const [unit, uw] of clusterUnits(word)) {
      if (line && lineW + uw > maxWidth) {
        out.push(line);
        line = unit;
        lineW = uw;
      } else {
        line += unit;
        lineW += uw;
      }
    }
  }
  if (line) {
    out.push(line);
  }
  return out.join(sep);
}
