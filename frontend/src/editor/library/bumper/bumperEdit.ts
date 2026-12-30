import type { BumperPosition } from "../../bumper/bumperDoc";
import type { EditAction } from "../../doc";

/** What every part of the bumper menu needs to change the intro or outro it is about. */
export interface BumperEdit {
  position: BumperPosition;
  dispatch: (action: EditAction) => void;
  /** For changes that go on, such as typing; they become one step with `commit`. */
  preview: (action: EditAction) => void;
  commit: () => void;
}
