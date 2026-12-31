import { memo, useCallback } from "react";
import type { EditAction } from "../../doc";
import type { TextMark } from "../../keyword/textMarks";
import { WordButtons } from "./WordButtons";

export interface LineKeywordsProps {
  id: number;
  /** Position of the line in the clip, counted from 1. */
  number: number;
  text: string;
  language: string | null;
  marks: TextMark[] | undefined;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

/** The words of one subtitle line as buttons. Memoized: the list around it is drawn again on every playback tick. */
export const LineKeywords = memo(function LineKeywords({
  id, number, text, language, marks, locked, dispatch,
}: LineKeywordsProps) {
  const toggle = useCallback(
    (index: number, word: string) => dispatch({ type: "toggleLineWord", id, index, word }),
    [dispatch, id],
  );
  return (
    <WordButtons
      label={`Kata kunci baris ${number}`}
      text={text} language={language} marks={marks} locked={locked} onToggle={toggle}
    />
  );
});
