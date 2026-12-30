import type { BumperPreview } from "../../../api/bumper";
import type { BumperPosition } from "../../bumper/bumperDoc";

/** What the editor around the menu knows about the bumpers. */
export interface BumperLink {
  position: BumperPosition;
  onPosition: (position: BumperPosition) => void;
  /** Changes with every save. */
  updatedAt: string;
  /** Changes when the samples of the designs would look different. */
  sampleRevision: string;
  bumperPreview: BumperPreview | null;
  onShowBumper: () => void;
  flushNow: () => Promise<boolean>;
  /** Plays the clip from a second of it. */
  playFrom: (at: number) => void;
  pause: () => void;
}
