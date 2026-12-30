import { formatSeconds } from "../../audio/audioUi";
import { BUMPER_TABLE, type BumperPatch, type BumperSpec } from "../../bumper/bumperDoc";
import { GestureSliderInput } from "../../properties/SliderField";
import type { BumperEdit } from "./bumperEdit";

const { limits } = BUMPER_TABLE;
const TRANSITIONS = [
  { id: "fade", label: "Memudar" },
  { id: "potong", label: "Potong" },
] as const;

export interface BumperTimingProps extends BumperEdit {
  bumper: BumperSpec;
  /** Length of what is shown, when it can run out. */
  availableS: number | null;
  /** The most this material allows, in whole tenths. */
  longest: number;
  /** The length of the video is not known (yet), so how long it can be shown is not either. */
  lengthUnknown: boolean;
}

/** The new length; a video that would run out before it starts earlier. */
function lengthPatch(bumper: BumperSpec, duration: number, availableS: number | null): BumperPatch {
  if (bumper.kind !== "video" || availableS === null) return { kind: bumper.kind, duration };
  const lastStart = Math.max(0, Math.round((availableS - duration) * 1000) / 1000);
  return { kind: "video", duration, trim_start: Math.min(bumper.trim_start, lastStart) };
}

export function BumperTiming({
  bumper, availableS, longest, lengthUnknown, position, dispatch, preview, commit,
}: BumperTimingProps) {
  return (
    <>
      <h3 className="editor-lib-subheading caps">Waktu</h3>
      <div className="editor-field">
        <span aria-hidden="true">{`Durasi (${formatSeconds(bumper.duration)})`}</span>
        <GestureSliderInput
          aria-label="Durasi"
          disabled={lengthUnknown}
          min={limits[position][0]}
          max={Math.max(longest, bumper.duration)}
          step={limits.step}
          value={bumper.duration}
          onPreviewValue={(value) =>
            preview({
              type: "patchBumper", position, patch: lengthPatch(bumper, Math.round(value * 10) / 10, availableS),
            })
          }
          onCommit={commit}
        />
      </div>
      <div className="editor-field">
        <span aria-hidden="true">Transisi</span>
        <div className="cover-words" role="group" aria-label="Transisi">
          {TRANSITIONS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`editor-btn${bumper.transition === id ? " is-active" : ""}`}
              aria-pressed={bumper.transition === id}
              onClick={() => dispatch({ type: "patchBumper", position, patch: { kind: bumper.kind, transition: id } })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
