import type { SubtitleLine, SubtitleWord } from "../api/clips";
import { carryMarks, remarkForLanguage, withMarks } from "../editor/keyword/textMarks";
import { isNoSpaceLanguage, tokenizeSubtitle } from "./subtitleTokens";

export { isNoSpaceLanguage, tokenizeSubtitle };

export const MIN_LINE_SEC = 0.2;
export const NUDGE_SEC = 0.1;

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function formatClock(sec: number): string {
  const totalCs = Math.round(Math.max(0, sec) * 100);
  const mm = String(Math.floor(totalCs / 6000)).padStart(2, "0");
  const ss = String(Math.floor((totalCs % 6000) / 100)).padStart(2, "0");
  const cc = String(totalCs % 100).padStart(2, "0");
  return `${mm}:${ss},${cc}`;
}

export function setLineTime(
  lines: SubtitleLine[],
  id: number,
  edge: "start" | "end",
  value: number,
  duration: number,
): SubtitleLine[] {
  const idx = lines.findIndex((l) => l.id === id);
  if (idx === -1) return lines;
  const line = lines[idx];
  const minBound = idx > 0 ? lines[idx - 1].end : 0;
  const maxBound = idx < lines.length - 1 ? lines[idx + 1].start : Math.max(0, duration);

  let nextStart = line.start;
  let nextEnd = line.end;
  if (edge === "start") {
    const upper = Math.max(minBound, line.end - MIN_LINE_SEC);
    nextStart = r3(Math.max(minBound, Math.min(value, upper)));
  } else {
    const lower = Math.min(maxBound, line.start + MIN_LINE_SEC);
    nextEnd = r3(Math.min(maxBound, Math.max(value, lower)));
  }

  return lines.map((l, i) => (i === idx ? { ...l, start: nextStart, end: nextEnd } : l));
}

export function canNudge(
  lines: SubtitleLine[],
  id: number,
  edge: "start" | "end",
  delta: number,
  duration: number,
): boolean {
  const idx = lines.findIndex((l) => l.id === id);
  if (idx === -1) return false;
  const current = lines[idx][edge];
  const next = setLineTime(lines, id, edge, current + delta, duration);
  return Math.abs(next[idx][edge] - current) >= 0.001;
}

export function splitLine(
  lines: SubtitleLine[],
  id: number,
  cursor: number,
  nextId: number,
  language?: string | null,
): SubtitleLine[] {
  const idx = lines.findIndex((l) => l.id === id);
  if (idx === -1) return lines;
  const line = lines[idx];
  const leftText = line.text.slice(0, cursor).trim();
  const rightText = line.text.slice(cursor).trim();
  if (!leftText || !rightText) return lines;

  const fullTokens = tokenizeSubtitle(line.text, language);
  const leftTokens = tokenizeSubtitle(leftText, language);
  const rightTokens = tokenizeSubtitle(rightText, language);
  const words = line.words ?? [];
  const wordsValid =
    words.length > 0 &&
    words.length === fullTokens.length &&
    !words.some((w) => w.approx) &&
    leftTokens.length > 0 &&
    rightTokens.length > 0 &&
    leftTokens.length + rightTokens.length === fullTokens.length;

  let splitTime: number;
  let leftWords: SubtitleWord[] = [];
  let rightWords: SubtitleWord[] = [];

  if (wordsValid) {
    splitTime = r3(words[leftTokens.length].start);
    leftWords = words.slice(0, leftTokens.length);
    rightWords = words.slice(leftTokens.length);
  } else {
    const ratio = leftText.length / (leftText.length + rightText.length);
    splitTime = r3(line.start + (line.end - line.start) * ratio);
  }

  if (line.end - line.start > 0.002) {
    splitTime = r3(Math.max(line.start + 0.001, Math.min(splitTime, line.end - 0.001)));
  }

  // A cut inside a word leaves a piece of it on both sides, and both keep its mark.
  const marks = line.marks ?? [];
  const firstRight = fullTokens.length - rightTokens.length;
  const leftMarks = marks.filter((mark) => mark.i < leftTokens.length);
  const rightMarks = marks.flatMap((mark) =>
    mark.i >= firstRight ? [{ ...mark, i: mark.i - firstRight }] : [],
  );

  const leftLine: SubtitleLine = {
    ...withMarks(line, leftMarks),
    end: splitTime,
    text: leftText,
    edited: true,
    words: leftWords,
  };
  const rightLine: SubtitleLine = {
    ...withMarks(line, rightMarks),
    id: nextId,
    start: splitTime,
    text: rightText,
    edited: true,
    words: rightWords,
  };

  return [...lines.slice(0, idx), leftLine, rightLine, ...lines.slice(idx + 1)];
}

/** The merged line counts as `language`, the one of the first line; the next one may be in the other language. */
export function mergeWithNext(
  lines: SubtitleLine[],
  id: number,
  language: string | null,
  nextLanguage: string | null = language,
): SubtitleLine[] {
  const idx = lines.findIndex((l) => l.id === id);
  if (idx === -1 || idx >= lines.length - 1) return lines;
  const a = lines[idx];
  const b = lines[idx + 1];
  const glue = isNoSpaceLanguage(language) ? "" : " ";
  const text = [a.text.trim(), b.text.trim()].filter(Boolean).join(glue);
  const words = [...(a.words ?? []), ...(b.words ?? [])];
  const firstWords = tokenizeSubtitle(a.text, language).length;
  const nextMarks = remarkForLanguage(b.text, b.marks ?? [], nextLanguage, language).map((mark) => ({
    ...mark,
    i: mark.i + firstWords,
  }));
  const merged: SubtitleLine = {
    ...withMarks(a, [...(a.marks ?? []), ...nextMarks]),
    end: b.end,
    text,
    edited: true,
    words,
  };
  return [...lines.slice(0, idx), merged, ...lines.slice(idx + 2)];
}

export function removeLine(
  lines: SubtitleLine[],
  id: number,
): { lines: SubtitleLine[]; removed: SubtitleLine; index: number } {
  const index = lines.findIndex((l) => l.id === id);
  if (index === -1) {
    throw new Error(`Baris ${id} tidak ditemukan.`);
  }
  return {
    lines: [...lines.slice(0, index), ...lines.slice(index + 1)],
    removed: lines[index],
    index,
  };
}

export function restoreLine(
  lines: SubtitleLine[],
  removed: SubtitleLine,
  index: number,
): SubtitleLine[] {
  const pos = Math.max(0, Math.min(index, lines.length));
  return [...lines.slice(0, pos), removed, ...lines.slice(pos)];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wordRegex(needle: string): RegExp | null {
  if (!needle) return null;
  const escaped = escapeRegExp(needle);
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "giu");
}

export function countMatches(lines: SubtitleLine[], needle: string): number {
  const re = wordRegex(needle);
  if (!re) return 0;
  let count = 0;
  for (const line of lines) {
    const matches = line.text.match(re);
    if (matches) count += matches.length;
  }
  return count;
}

export function replaceAll(
  lines: SubtitleLine[],
  needle: string,
  replacement: string,
  languageOf: (line: SubtitleLine) => string | null,
): { lines: SubtitleLine[]; changed: number } {
  const re = wordRegex(needle);
  if (!re) return { lines, changed: 0 };
  let changed = 0;
  const nextLines = lines.map((line) => {
    const nextText = line.text.replace(re, replacement);
    if (nextText !== line.text) {
      changed += 1;
      const marks = carryMarks(line.text, nextText, line.marks ?? [], languageOf(line));
      return { ...withMarks(line, marks), text: nextText, edited: true };
    }
    return line;
  });
  return { lines: nextLines, changed };
}

export function activeLineId(lines: SubtitleLine[], t: number): number | null {
  for (const line of lines) {
    if (t >= line.start && t <= line.end) {
      return line.id;
    }
  }
  return null;
}
