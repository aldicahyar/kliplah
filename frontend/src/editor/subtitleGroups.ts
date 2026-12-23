import type { SubtitleLine, SubtitleWord } from "../api/clips";
import { isNoSpaceLanguage, tokenizeSubtitle } from "../lib/subtitleEdit";

/** Three frames at 30 fps: a shorter caption is gone before it can be seen. */
const MIN_PART_S = 0.1;

const roundMs = (seconds: number) => Math.round(seconds * 1000) / 1000;

function isSameGroup(a: SubtitleLine, b: SubtitleLine): boolean {
  return (
    typeof a.split_group === "number" &&
    a.split_group === b.split_group &&
    a.animation?.mode === b.animation?.mode &&
    a.animation?.type === b.animation?.type &&
    (a.source ?? "whisper") === (b.source ?? "whisper")
  );
}

/** Neighbouring parts of the same preset split together; every other line on its own. */
export function groupLines(lines: SubtitleLine[]): SubtitleLine[][] {
  const groups: SubtitleLine[][] = [];
  for (const line of lines) {
    const group = groups[groups.length - 1];
    if (group && isSameGroup(group[0], line)) group.push(line);
    else groups.push([line]);
  }
  return groups;
}

/** The line a group was cut from. Same rules as `join_group` in backend/app/domain/subtitle_groups.py. */
export function joinGroup(group: SubtitleLine[]): SubtitleLine {
  // Every part of a preset split repeats the original of the whole line.
  const originals = group
    .map((line) => line.text_original ?? "")
    .filter((original, i, all) => original && original !== all[i - 1]);
  return {
    ...group[0],
    end: group[group.length - 1].end,
    text: tokenizeSubtitle(group.map((line) => line.text).join(" ")).join(" "),
    text_original: originals.join(" ") || null,
    edited: group.some((line) => line.edited === true),
    words: group.flatMap((line) => line.words ?? []),
  };
}

/** Word times that belong to the text and lie inside the line; a line trimmed just now may break the latter. */
function usableWords(line: SubtitleLine, wordCount: number): SubtitleWord[] {
  const words = line.words ?? [];
  const usable =
    words.length === wordCount &&
    words.every(
      (word, i) =>
        !word.approx &&
        (i === 0 ||
          (word.start >= words[i - 1].start && word.start > line.start && word.start < line.end)),
    );
  return usable ? words : [];
}

/** Edges of all parts, moved as little as needed to give every part a visible duration. */
function partEdges(line: SubtitleLine, texts: string[], firstWords: (SubtitleWord | undefined)[]): number[] {
  const duration = line.end - line.start;
  const minPart = Math.min(MIN_PART_S, duration / texts.length);
  const totalChars = texts.join("").length;
  const edges = [line.start];
  let chars = 0;
  for (let i = 1; i < texts.length; i += 1) {
    chars += texts[i - 1].length;
    const wanted = firstWords[i]?.start ?? line.start + (duration * chars) / totalChars;
    const latest = line.end - minPart * (texts.length - i);
    edges.push(roundMs(Math.min(latest, Math.max(edges[i - 1] + minPart, wanted))));
  }
  return [...edges, line.end];
}

function fitWords(words: SubtitleWord[], start: number, end: number): SubtitleWord[] {
  // The only word of a part is spoken for as long as the part is shown.
  if (words.length === 1) return [{ ...words[0], start, end }];
  return words
    .map((word) => ({ ...word, start: Math.max(start, word.start), end: Math.min(end, word.end) }))
    .filter((word) => word.end > word.start);
}

function cutLine(line: SubtitleLine, tokens: string[], maxWords: number): SubtitleLine[] {
  const firstTokens = tokens.flatMap((_, i) => (i % maxWords === 0 ? [i] : []));
  const texts = firstTokens.map((from) => tokens.slice(from, from + maxWords).join(" "));
  const words = usableWords(line, tokens.length);
  const edges = partEdges(line, texts, firstTokens.map((from) => words[from]));
  return texts.map((text, i) => ({
    ...line,
    start: edges[i],
    end: edges[i + 1],
    text,
    words: fitWords(words.slice(firstTokens[i], firstTokens[i] + maxWords), edges[i], edges[i + 1]),
  }));
}

export interface ResplitOptions {
  languageOf: (line: SubtitleLine) => string | null;
  languageMode: string;
}

/**
 * Join the parts of earlier preset splits and cut every line to at most `maxWords` words. Lines the
 * user split, joined or edited are never joined. Returns the same array when nothing changes.
 */
export function resplitLines(
  lines: SubtitleLine[],
  maxWords: number,
  { languageOf, languageMode }: ResplitOptions,
): SubtitleLine[] {
  let nextId = Math.max(0, ...lines.map((line) => line.id)) + 1;
  let nextSplitGroup = Math.max(0, ...lines.map((line) => line.split_group ?? 0)) + 1;
  let changed = false;
  const result = groupLines(lines).flatMap((group) => {
    // Without spaces every character counts as a word, so a word limit would cut words apart.
    if (isNoSpaceLanguage(languageOf(group[0]))) return group;
    const whole = joinGroup(group);
    const tokens = tokenizeSubtitle(whole.text);
    // `text_original` belongs to the whole line; each part would repeat it on screen.
    const keepWhole = languageMode !== "target" && Boolean(whole.text_original?.trim());
    const parts = cutLine(whole, tokens, keepWhole ? Math.max(1, tokens.length) : maxWords);
    const sameSplit =
      parts.length === group.length &&
      parts.every((part, i) => part.text === tokenizeSubtitle(group[i].text).join(" "));
    if (parts.length === 0 || sameSplit) return group;
    changed = true;
    const splitGroup = parts.length > 1 ? nextSplitGroup++ : null;
    return parts.map((part, i) => ({
      ...part,
      id: group[i]?.id ?? nextId++,
      split_group: splitGroup,
    }));
  });
  return changed ? result : lines;
}

/** Parts whose text or time the user changed become lines of their own, which no preset joins again. */
export function releaseEditedParts(before: SubtitleLine[], after: SubtitleLine[]): SubtitleLine[] {
  const oldById = new Map(before.map((line) => [line.id, line]));
  return after.map((line) => {
    const old = oldById.get(line.id);
    const untouched =
      old && old.text === line.text && old.start === line.start && old.end === line.end;
    return untouched || typeof line.split_group !== "number" ? line : { ...line, split_group: null };
  });
}
