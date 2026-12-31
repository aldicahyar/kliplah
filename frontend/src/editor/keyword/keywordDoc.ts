import type { SubtitleLine } from "../../api/clips";
import type { KeywordSuggestion, KeywordTexts } from "../../api/keywords";
import type { components } from "../../api/schema";
import { readSubtitleMode } from "../../lib/clipPreview";
import { isRecord } from "../../lib/overlayEdit";
import { tokenizeSubtitle } from "../../lib/subtitleTokens";
import { textLanguage } from "../captionLanguage";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { carryMarks, phrasesOf, toggleMark, withMarks, type TextMark } from "./textMarks";

/** The part of an AI result that is put on the clip; its texts tell which lines changed since. */
export type AiKeywords = Pick<
  components["schemas"]["KeywordAiResultOut"],
  "lines" | "hook_marks" | "hook_text"
>;
/** Marks of the rules, with the title they were found in; the lines carry their own text. */
export type AskedSuggestion = KeywordSuggestion & { hook_text: string };
/** The actions that can switch a clip to a keyword style. */
export type StyleAction = Extract<EditAction, { type: "applyStylePreset" | "setStyle" }>;

export type KeywordAction =
  | { type: "toggleLineWord"; id: number; index: number; word: string }
  | { type: "toggleHookWord"; index: number; word: string }
  | { type: "setLineColor"; id: number; color: string | null }
  | { type: "clearLineColors" }
  | {
      type: "suggestKeywords";
      /** Applied before the marks, so that one undo takes back both. */
      style: StyleAction | null;
      suggestion: AskedSuggestion | null;
      scope: "all" | "hook";
    }
  | { type: "useAiKeywords"; result: AiKeywords };

/** Language of `text` of one line; every line counts as the clip's language without both project languages. */
export function lineLanguage(
  line: Pick<SubtitleLine, "source"> | undefined,
  ctx: Pick<DocContext, "language" | "captionLanguages">,
): string | null {
  return line && ctx.captionLanguages ? textLanguage(line, ctx.captionLanguages) : ctx.language;
}

/** The title counts as the language of the first line, and has none without lines, like in the backend. */
export function titleLanguage(
  doc: { subtitles: Pick<SubtitleLine, "source">[] },
  ctx: Pick<DocContext, "language" | "captionLanguages">,
): string | null {
  const [firstLine] = doc.subtitles;
  return firstLine ? lineLanguage(firstLine, ctx) : null;
}

export function isKeywordStyle(style: Record<string, unknown>): boolean {
  const { subtitle } = style;
  return isRecord(subtitle) && readSubtitleMode(subtitle.mode) === "keyword";
}

/** The texts on screen, saved or not, as the suggestions need them. */
export function keywordTexts(doc: EditDoc, ctx: DocContext): KeywordTexts {
  return {
    lines: doc.subtitles.map((line) => ({ id: line.id, text: line.text, language: lineLanguage(line, ctx) })),
    hook_text: doc.hook_text,
  };
}

export function hasLineMarks(doc: EditDoc): boolean {
  return doc.subtitles.some((line) => (line.marks ?? []).length > 0);
}

/** `doc` with another title; without `marks`, the old ones stay on the words that are kept. */
export function withHookText(doc: EditDoc, text: string, ctx: DocContext, marks?: TextMark[]): EditDoc {
  const hookMarks = marks ?? carryMarks(doc.hook_text, text, doc.hook_marks, titleLanguage(doc, ctx));
  return { ...doc, hook_text: text, hook_marks: hookMarks };
}

/** `line` with another text; its marks stay on the words that are kept. */
export function withLineText(line: SubtitleLine, text: string, ctx: DocContext): SubtitleLine {
  const marks = carryMarks(line.text, text, line.marks ?? [], lineLanguage(line, ctx));
  return { ...withMarks(line, marks), text, edited: true };
}

function withColor(line: SubtitleLine, color: string | null): SubtitleLine {
  if (color !== null) return line.color === color ? line : { ...line, color };
  if (!("color" in line)) return line;
  const next = { ...line };
  delete next.color;
  return next;
}

/** `doc` with `change` applied to its lines; the same object when no line changed. */
function mapLines(doc: EditDoc, change: (line: SubtitleLine) => SubtitleLine): EditDoc {
  const subtitles = doc.subtitles.map(change);
  return subtitles.every((line, i) => line === doc.subtitles[i]) ? doc : { ...doc, subtitles };
}

function autoMarks(positions: number[], text: string, language: string | null): TextMark[] {
  const count = tokenizeSubtitle(text, language).length;
  return positions.filter((i) => i < count).map((i) => ({ i, by: "auto" }));
}

function isSameMarks(a: TextMark[], b: TextMark[]): boolean {
  return a.length === b.length && a.every((mark, n) => mark.i === b[n].i && mark.by === b[n].by);
}

function addSuggestion(
  doc: EditDoc,
  suggestion: AskedSuggestion,
  scope: "all" | "hook",
  ctx: DocContext,
): EditDoc {
  const byId = new Map(suggestion.lines.map((line) => [line.id, line]));
  const marked =
    scope === "hook"
      ? doc
      : mapLines(doc, (line) => {
          const found = byId.get(line.id);
          if (found?.text !== line.text || (line.marks ?? []).length > 0) return line;
          const marks = autoMarks(found.marks, line.text, lineLanguage(line, ctx));
          return marks.length > 0 ? withMarks(line, marks) : line;
        });
  if (doc.hook_marks.length > 0 || suggestion.hook_text !== doc.hook_text) return marked;
  const hookMarks = autoMarks(suggestion.hook_marks, doc.hook_text, titleLanguage(doc, ctx));
  return hookMarks.length > 0 ? { ...marked, hook_marks: hookMarks } : marked;
}

export interface AiKeywordChanges {
  doc: EditDoc;
  /** Keywords the result puts on the clip; neighbouring words count as one. */
  words: number;
  /** Checked lines that are gone or have another text by now. */
  skipped: number;
  /** Automatic keywords that go away without a new one in their line or title. */
  cleared: number;
  /** Lines and titles the AI has a choice for, but that belong to the user. */
  kept: number;
}

type CheckedLine = AiKeywords["lines"][number];

/** Finds the checked line of a line: by number, or by a text that only one has, because a trim renumbers lines. */
function checkedLineFinder(lines: CheckedLine[]): (line: SubtitleLine) => CheckedLine | undefined {
  const byId = new Map(lines.map((line) => [line.id, line]));
  const byText = new Map<string, CheckedLine | null>();
  for (const line of lines) byText.set(line.text, byText.has(line.text) ? null : line);
  return (line) => {
    const sameId = byId.get(line.id);
    return sameId?.text === line.text ? sameId : (byText.get(line.text) ?? undefined);
  };
}

/** What taking an AI result does: it replaces automatic marks and never touches a line the user marked. */
export function aiKeywordChanges(doc: EditDoc, result: AiKeywords, ctx: DocContext): AiKeywordChanges {
  const findChecked = checkedLineFinder(result.lines);
  const foundIds = new Set<number>();
  let words = 0;
  let cleared = 0;
  let kept = 0;

  function replaced(old: TextMark[], positions: number[], text: string, language: string | null): TextMark[] {
    if (old.some((mark) => mark.by === "user")) {
      if (positions.length > 0) kept += 1;
      return old;
    }
    const marks = autoMarks(positions, text, language);
    if (marks.length === 0) cleared += phrasesOf(old.map((mark) => mark.i)).length;
    words += phrasesOf(marks.map((mark) => mark.i)).length;
    return isSameMarks(old, marks) ? old : marks;
  }

  const marked = mapLines(doc, (line) => {
    const found = findChecked(line);
    if (!found) return line;
    foundIds.add(found.id);
    const old = line.marks ?? [];
    const marks = replaced(old, found.marks, line.text, lineLanguage(line, ctx));
    return marks === old ? line : withMarks(line, marks);
  });
  const hookMarks =
    result.hook_text === doc.hook_text
      ? replaced(doc.hook_marks, result.hook_marks, doc.hook_text, titleLanguage(doc, ctx))
      : doc.hook_marks;
  return {
    doc: hookMarks === doc.hook_marks ? marked : { ...marked, hook_marks: hookMarks },
    words,
    skipped: result.lines.length - foundIds.size,
    cleared,
    kept,
  };
}

/** For `suggestKeywords`, `doc` already has the style of the action. */
export function applyKeywordAction(doc: EditDoc, action: KeywordAction, ctx: DocContext): EditDoc {
  switch (action.type) {
    case "toggleLineWord":
      return mapLines(doc, (line) => {
        if (line.id !== action.id) return line;
        const word = tokenizeSubtitle(line.text, lineLanguage(line, ctx))[action.index];
        return word === action.word ? withMarks(line, toggleMark(line.marks ?? [], action.index)) : line;
      });
    case "toggleHookWord": {
      const word = tokenizeSubtitle(doc.hook_text, titleLanguage(doc, ctx))[action.index];
      if (word !== action.word) return doc;
      return { ...doc, hook_marks: toggleMark(doc.hook_marks, action.index) };
    }
    case "setLineColor":
      return mapLines(doc, (line) => (line.id === action.id ? withColor(line, action.color) : line));
    case "clearLineColors":
      return mapLines(doc, (line) => withColor(line, null));
    case "suggestKeywords":
      return action.suggestion ? addSuggestion(doc, action.suggestion, action.scope, ctx) : doc;
    case "useAiKeywords":
      return aiKeywordChanges(doc, action.result, ctx).doc;
  }
}
