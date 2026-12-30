import { CoverError, CoverStatus } from "../cover/CoverNotes";
import type { CardSuggestion, SuggestionSource } from "./useCardSuggestion";

export interface SuggestionNotesProps {
  /** Only about questions that were asked from the place these notes stand at. */
  of: SuggestionSource["kind"];
  suggestion: CardSuggestion;
}

export function SuggestionNotes({ of, suggestion }: SuggestionNotesProps) {
  const isMine = suggestion.asked === of;
  return (
    <>
      <CoverStatus text={isMine && suggestion.pending ? "Menyiapkan kartu..." : null} />
      <CoverError text={isMine ? suggestion.error : null} />
    </>
  );
}
