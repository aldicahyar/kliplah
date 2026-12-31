import type { CaptionAnimation, SubtitleLine } from "../../api/clips";
import type { EffectivePreviewStyle, PreviewHighlightBoxStyle, SubtitleMode } from "../../lib/clipPreview";
import type { CaptionLanguageMode } from "../captionLanguage";
import { KEYWORD_SCALE_MAX, resolveEmphasis, type Emphasis } from "../emphasis";
import { phrasesOf } from "./textMarks";

/** What the marked words of a line get. */
export interface Keyword {
  marks: number[];
  scale: number;
  font: string | null;
  box: PreviewHighlightBoxStyle;
  /** Keywords in earlier lines of the clip; it picks the first box color of this line. */
  before: number;
}

/** How one line is drawn: with a larger spoken word, with keywords, or plain when both are null. */
export interface CaptionLook {
  emphasis: Emphasis | null;
  keyword: Keyword | null;
  animation: CaptionAnimation;
  /** Style of the clip with the text color of the line. */
  preview: EffectivePreviewStyle;
}

type MarkedLine = Pick<SubtitleLine, "marks" | "text_original">;

/** Marks count the words of `text`, so they mean nothing while the original text is the one shown. */
function shownMarks(line: MarkedLine, languageMode: CaptionLanguageMode): number[] {
  if (languageMode === "original" && line.text_original?.trim()) return [];
  return (line.marks ?? []).map((mark) => mark.i);
}

/** Keyword captions do not move the spoken word, so a choice left over from another mode counts as none. */
export function shownCaptionAnimation(mode: SubtitleMode, animation: CaptionAnimation): CaptionAnimation {
  return mode === "keyword" && animation.mode === "active" ? { ...animation, mode: "none" } : animation;
}

/** Animation a line is drawn with. */
export function captionAnimation(
  mode: SubtitleMode,
  line: Pick<SubtitleLine, "animation">,
  clipAnimation: CaptionAnimation,
): CaptionAnimation {
  return shownCaptionAnimation(mode, line.animation ?? clipAnimation);
}

/** Keywords in the lines before line `id`, by time. Same count as `_m1_lines` in the backend. */
export function keywordsBefore(
  lines: ReadonlyArray<MarkedLine & { id?: number; start: number }>,
  id: number,
  languageMode: CaptionLanguageMode,
): number {
  const at = lines.findIndex((line) => line.id === id);
  if (at === -1) return 0;
  const { start } = lines[at];
  return lines
    .filter((line, i) => line.start < start || (line.start === start && i < at))
    .reduce((count, line) => count + phrasesOf(shownMarks(line, languageMode)).length, 0);
}

export function resolveCaptionLook(
  preview: EffectivePreviewStyle,
  line: SubtitleLine,
  before: number,
  languageMode: CaptionLanguageMode,
): CaptionLook {
  const { subtitle } = preview;
  const animation = captionAnimation(subtitle.mode, line, subtitle.animation);
  const marks = subtitle.mode === "keyword" ? shownMarks(line, languageMode) : [];
  return {
    emphasis: resolveEmphasis(subtitle, animation),
    keyword:
      marks.length > 0
        ? {
            marks,
            scale: Math.min(subtitle.highlightScale, KEYWORD_SCALE_MAX),
            font: subtitle.highlightFont,
            box: subtitle.highlightBox,
            before,
          }
        : null,
    animation,
    preview: line.color ? { ...preview, subtitle: { ...subtitle, color: line.color } } : preview,
  };
}
