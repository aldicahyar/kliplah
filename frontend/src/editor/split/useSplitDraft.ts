import { useMemo, useReducer } from "react";
import { MIN_PEOPLE, type FaceBox, type Point, type SplitPerson } from "../../lib/peopleSplit";
import { reduceDraft, startDraft, takenFaces, type DraftAction, type DraftFrame, type SplitDraft } from "./splitDraft";

const TOO_MANY = "Paling banyak 3 orang. Hapus satu dulu.";
const TOO_FEW = "Pilih minimal 2 orang.";

export interface SplitDraftControls {
  people: SplitPerson[];
  /** Stable keys of the people, in the same order. */
  ids: number[];
  selected: number | null;
  /** Per found face, the index of the person who has it. */
  taken: (number | null)[];
  message: string | null;
  add: (point: Point, face: FaceBox | null) => void;
  remove: (index: number) => void;
  move: (from: number, to: number) => void;
  /** Shift the crop by shares of the picture. */
  pan: (index: number, dx: number, dy: number) => void;
  /** Put the middle of the crop at a point of the picture. */
  place: (index: number, x: number, y: number) => void;
  zoom: (index: number, value: number) => void;
  select: (index: number) => void;
}

function messageOf(draft: SplitDraft): string | null {
  if (draft.isFull) return TOO_MANY;
  return draft.entries.length < MIN_PEOPLE ? TOO_FEW : null;
}

/** The people being picked; nothing reaches the clip until the window applies them. */
export function useSplitDraft({
  initial,
  src,
  canvas,
  faces,
}: DraftFrame & { initial: SplitPerson[] }): SplitDraftControls {
  const frame = useMemo(() => ({ src, canvas, faces }), [src, canvas, faces]);
  const [draft, dispatch] = useReducer(
    (state: SplitDraft, action: DraftAction) => reduceDraft(state, action, frame),
    initial,
    startDraft,
  );
  const { entries, selected } = draft;
  const people = useMemo(() => entries.map((entry) => entry.person), [entries]);
  const ids = useMemo(() => entries.map((entry) => entry.id), [entries]);
  const taken = useMemo(() => takenFaces(entries, frame), [entries, frame]);
  const actions = useMemo(
    () => ({
      add: (point: Point, face: FaceBox | null) => dispatch({ type: "add", point, face }),
      remove: (index: number) => dispatch({ type: "remove", index }),
      move: (from: number, to: number) => dispatch({ type: "move", from, to }),
      pan: (index: number, dx: number, dy: number) => dispatch({ type: "pan", index, dx, dy }),
      place: (index: number, x: number, y: number) => dispatch({ type: "place", index, x, y }),
      zoom: (index: number, value: number) => dispatch({ type: "zoom", index, value }),
      select: (index: number) => dispatch({ type: "select", index }),
    }),
    [],
  );
  return { people, ids, selected, taken, message: messageOf(draft), ...actions };
}
