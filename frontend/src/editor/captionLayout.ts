import metricsData from "../../../shared/font_metrics.json";
import type { CaptionAnimation, SubtitleLine, SubtitleWord } from "../api/clips";
import { DEFAULT_CANVAS, captionMaxWidth } from "./canvas";

export const CAPTION_MAX_WIDTH = captionMaxWidth(DEFAULT_CANVAS);
const NO_SPACE_LANGUAGES = new Set(["ja", "zh", "th"]);

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export interface NormalizedLine {
  id: number;
  start: number;
  end: number;
  text: string;
  words: SubtitleWord[];
  edited: boolean;
  original: string | null;
  animation: CaptionAnimation | null;
}

interface FontMetricEntry {
  units_per_em: number;
  ascender: number;
  descender: number;
  line_gap: number;
  win_ascent: number;
  win_descent: number;
  cap_height: number;
  ass_em_scale: number;
  advances: Record<string, number>;
}

const METRICS = metricsData as Record<string, FontMetricEntry>;

function baseLanguage(language: string | null | undefined): string {
  return (language ?? "").trim().toLowerCase().replace(/_/g, "-").split("-")[0];
}

export function glueForLanguage(language: string | null | undefined): string {
  return NO_SPACE_LANGUAGES.has(baseLanguage(language)) ? "" : " ";
}

export function tokenizeText(text: string, language: string | null = null): string[] {
  if (NO_SPACE_LANGUAGES.has(baseLanguage(language))) {
    return Array.from(text).filter((ch) => !/\s/.test(ch));
  }
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

function wordsMatchText(
  words: SubtitleWord[] | undefined,
  text: string,
  language: string | null = null,
): boolean {
  if (!words || words.length === 0) return false;
  const tokens = tokenizeText(text, language);
  if (words.length !== tokens.length) return false;
  return !words.some((w) => Boolean(w.approx));
}

export function normalizeLine(
  line: SubtitleLine,
  opts: { uppercase: boolean; languageMode: string; language: string | null },
): NormalizedLine {
  const up = (s: string) => (opts.uppercase ? s.toUpperCase() : s);
  const origSrc =
    line.text_original && line.text_original.trim() ? line.text_original : null;

  let shown: string;
  let orig: string | null;
  if (opts.languageMode === "original") {
    shown = origSrc ? up(origSrc) : up(line.text);
    orig = null;
  } else if (opts.languageMode === "bilingual") {
    shown = up(line.text);
    orig = origSrc ? up(origSrc) : null;
  } else {
    shown = up(line.text);
    orig = null;
  }

  const rawWords = line.words ?? [];
  const hasApprox =
    line.source === "translated" || rawWords.some((w) => Boolean(w.approx));
  const words =
    hasApprox || opts.languageMode !== "target"
      ? []
      : rawWords.map((w) => ({ ...w, w: up(w.w) }));
  const edited = wordsMatchText(rawWords, line.text, opts.language)
    ? false
    : Boolean(line.edited);

  return {
    id: line.id,
    start: line.start,
    end: line.end,
    text: shown,
    words,
    edited,
    original: orig,
    animation: line.animation ?? null,
  };
}

export function effectiveWords(
  line: NormalizedLine,
  language: string | null = null,
): TimedWord[] {
  if (line.words.length > 0 && !line.edited) {
    return line.words.map((w) => ({ text: w.w, start: w.start, end: w.end }));
  }
  const tokens = tokenizeText(line.text, language);
  if (tokens.length === 0) return [];
  const n = tokens.length;
  const step = (line.end - line.start) / n;
  return tokens.map((tok, i) => ({
    text: tok,
    start: line.start + i * step,
    end: i === n - 1 ? line.end : line.start + (i + 1) * step,
  }));
}

function isWideCodepoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xd7b0 && cp <= 0xd7ff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x31f0 && cp <= 0x31ff) ||
    (cp >= 0xff65 && cp <= 0xff9f) ||
    (cp >= 0x1aff0 && cp <= 0x1b16f) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2ee5f) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f) ||
    (cp >= 0x30000 && cp <= 0x323af) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x1f000 && cp <= 0x1faff)
  );
}

function charAdvance(
  cp: number,
  advances: Record<string, number>,
  unitsPerEm: number,
): number {
  const adv = advances[String(cp)];
  if (adv !== undefined) return adv;
  if (isWideCodepoint(cp) || cp >= 0x1f000) return unitsPerEm;
  return Math.round(0.55 * unitsPerEm);
}

export function fontMetrics(family: string): FontMetricEntry {
  return METRICS[family] ?? METRICS["Montserrat ExtraBold"];
}

export function textWidth(text: string, family: string, size: number): number {
  const m = fontMetrics(family);
  const upm = m.units_per_em;
  const scale = (size / upm) * m.ass_em_scale;
  let total = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    total += charAdvance(cp, m.advances, upm);
  }
  return total * scale;
}

export function lineHeight(family: string, size: number): number {
  const m = fontMetrics(family);
  const span = m.ascender - m.descender;
  if (span <= 0) return size;
  return (size * (span + m.line_gap)) / span;
}

export function breakLines(
  words: string[],
  family: string,
  size: number,
  maxWidth = CAPTION_MAX_WIDTH,
  glue = " ",
): number[][] {
  if (words.length === 0) return [];
  const lines: number[][] = [];
  let cur: number[] = [];
  let curText = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const cand = cur.length === 0 ? w : `${curText}${glue}${w}`;
    if (cur.length > 0 && textWidth(cand, family, size) > maxWidth) {
      lines.push(cur);
      cur = [i];
      curText = w;
    } else {
      cur.push(i);
      curText = cand;
    }
  }
  if (cur.length > 0) lines.push(cur);
  return lines;
}

/** Moves the last words of a row down for as long as `canMoveDown` allows it, so that rows get more even. */
export function balanceRows<T>(greedy: T[][], canMoveDown: (upper: T[], lower: T[]) => boolean): T[][] {
  const rows = [...greedy];
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = rows.length - 1; i > 0; i -= 1) {
      while (rows[i - 1].length > 1 && canMoveDown(rows[i - 1], rows[i])) {
        rows[i] = [rows[i - 1][rows[i - 1].length - 1], ...rows[i]];
        rows[i - 1] = rows[i - 1].slice(0, -1);
        changed = true;
      }
    }
  }
  return rows;
}

export function balanceBreakLines(
  tokens: string[],
  family: string,
  size: number,
  maxWidth = CAPTION_MAX_WIDTH,
  glue = " ",
): string[][] {
  if (tokens.length === 0) return [];
  const rows = breakLines(tokens, family, size, maxWidth, glue).map((row) =>
    row.map((i) => tokens[i]),
  );
  return balanceRows(rows, (upper, lower) => {
    const lowerWidth = textWidth([upper[upper.length - 1], ...lower].join(glue), family, size);
    const upperWidth = textWidth(upper.slice(0, -1).join(glue), family, size);
    return lowerWidth <= upperWidth && lowerWidth <= maxWidth;
  });
}
