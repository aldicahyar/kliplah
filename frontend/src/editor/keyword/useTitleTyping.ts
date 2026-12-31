import { useCallback, useRef } from "react";
import { deepEqual, type EditAction, type EditDoc } from "../doc";
import { carryMarks, type TextMark } from "./textMarks";

interface Title {
  text: string;
  marks: TextMark[];
}

type SetHookText = Extract<EditAction, { type: "setHookText" }>;

export interface TitleTyping {
  /** The change that puts `text` in the title, with the marks it had before the typing began. */
  typed: (text: string) => SetHookText;
  /** The field was left: the next typing begins from the title as it is then. */
  end: () => void;
}

/**
 * Marks of a title that is typed letter by letter. Carrying them from one keystroke to the next would lose
 * the mark of a word that is erased and typed again, so they are carried from where the typing began.
 */
export function useTitleTyping(doc: EditDoc, language: string | null): TitleTyping {
  const typingRef = useRef<{ start: Title; shown: Title } | null>(null);
  const onScreen: Title = { text: doc.hook_text, marks: doc.hook_marks };

  const typed = (text: string): SetHookText => {
    const typing = typingRef.current;
    // An undo, a click on a word or a suggestion meanwhile makes the title on screen the new start.
    const start = typing && deepEqual(typing.shown, onScreen) ? typing.start : onScreen;
    const marks = carryMarks(start.text, text, start.marks, language);
    typingRef.current = { start, shown: { text, marks } };
    return { type: "setHookText", text, marks };
  };
  const end = useCallback(() => {
    typingRef.current = null;
  }, []);

  return { typed, end };
}
