import { vi } from "vitest";
import type { EditAction } from "../editor/doc";
import type { KeywordStyleControls } from "../editor/keyword/useKeywordStyle";

type Dispatch = (action: EditAction) => void;
const known = new WeakMap<Dispatch, KeywordStyleControls>();

/** Applies styles through `dispatch` right away; the same object for the same `dispatch`, like in the editor. */
export function keywordControls(dispatch: Dispatch = () => {}): KeywordStyleControls {
  const applyStyle: KeywordStyleControls["applyStyle"] = (action, onApplied) => {
    dispatch(action);
    onApplied?.();
  };
  const controls = known.get(dispatch) ?? { applyStyle, suggestNow: vi.fn(), busy: false };
  known.set(dispatch, controls);
  return controls;
}
