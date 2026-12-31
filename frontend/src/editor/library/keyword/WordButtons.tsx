import { memo } from "react";
import { tokenizeSubtitle } from "../../../lib/subtitleTokens";
import type { TextMark } from "../../keyword/textMarks";

export interface WordButtonsProps {
  /** Accessible name of the group. */
  label: string;
  text: string;
  language: string | null;
  marks: TextMark[] | undefined;
  locked: boolean;
  /** `word` is the text that was clicked; it may be gone by the time the click is handled. */
  onToggle: (index: number, word: string) => void;
}

/** The words of a line or a title as buttons that mark them. Memoized: long clips show hundreds of them. */
export const WordButtons = memo(function WordButtons({
  label, text, language, marks, locked, onToggle,
}: WordButtonsProps) {
  const marked = new Set((marks ?? []).map((mark) => mark.i));
  return (
    <div className="keyword-words" role="group" aria-label={label}>
      {tokenizeSubtitle(text, language).map((word, index) => (
        <button
          key={`${index}-${word}`}
          type="button"
          className="keyword-word"
          aria-pressed={marked.has(index)}
          disabled={locked}
          onClick={() => onToggle(index, word)}
        >
          {word}
        </button>
      ))}
    </div>
  );
});
