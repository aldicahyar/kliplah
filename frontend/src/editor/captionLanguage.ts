import type { SubtitleLine } from "../api/clips";

const TRANSLATED_SOURCE = "translated";

/**
 * A project has two languages, and one clip can mix them: translated lines are in the target
 * language, while lines whose translation failed stay in the source language. Same rules as
 * backend/app/domain/caption_language.py (shared/caption_language_cases.json).
 */
export interface CaptionLanguages {
  source: string | null;
  target: string | null;
}

export type CaptionLanguageMode = "target" | "bilingual" | "original";

/** Language of a line's `text`. */
export function textLanguage(
  line: Pick<SubtitleLine, "source">,
  languages: CaptionLanguages,
): string | null {
  return line.source === TRANSLATED_SOURCE
    ? languages.target || languages.source
    : languages.source || languages.target;
}

/** Language of the main text drawn for a line; "original" mode falls back to `text`. */
export function shownLanguage(
  line: Pick<SubtitleLine, "source" | "text_original">,
  languageMode: string,
  languages: CaptionLanguages,
): string | null {
  if (languageMode === "original" && line.text_original?.trim()) {
    return languages.source || languages.target;
  }
  return textLanguage(line, languages);
}

/** Language most captions of a clip are shown in, for controls that are not tied to one line. */
export function clipCaptionLanguage(
  languageMode: string,
  languages: CaptionLanguages,
): string | null {
  return languageMode === "original"
    ? languages.source || languages.target
    : languages.target || languages.source;
}

export function readLanguageMode(docStyle: Record<string, unknown> | undefined): CaptionLanguageMode {
  const subtitle = docStyle?.subtitle;
  if (typeof subtitle !== "object" || subtitle === null) return "target";
  const mode = "language_mode" in subtitle ? subtitle.language_mode : null;
  return mode === "bilingual" || mode === "original" ? mode : "target";
}

/** Language to draw one line in; without a line or both project languages, the clip-wide one. */
export function lineCaptionLanguage(
  line: Pick<SubtitleLine, "source" | "text_original"> | null | undefined,
  docStyle: Record<string, unknown>,
  ctx: { language: string | null; captionLanguages?: CaptionLanguages },
): string | null {
  if (!line || !ctx.captionLanguages) return ctx.language;
  return shownLanguage(line, readLanguageMode(docStyle), ctx.captionLanguages);
}
