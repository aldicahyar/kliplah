import { useId } from "react";
import type { CoverPreview } from "../../../api/cover";
import { COVER_TABLE, type CoverBase, type CoverFraming as Framing } from "../../cover/coverDoc";
import { GestureSliderInput } from "../../properties/SliderField";

const [MIN_ZOOM, MAX_ZOOM] = COVER_TABLE.limits.zoom;
const ZOOM_STEP = 0.05;

export interface MoveSliderProps {
  label: string;
  /** Share of the room to move, from 0 to 1; null until the first preview tells where it is. */
  place: number | null;
  canMove: boolean;
  /** Why it cannot be moved. */
  stuckText?: string;
  onMove: (place: number) => void;
  onCommit: () => void;
}

export function MoveSlider({
  label, place, canMove, stuckText = "Perbesar zoom untuk menggeser.", onMove, onCommit,
}: MoveSliderProps) {
  const hintId = useId();
  const percent = Math.round((place ?? 0.5) * 100);
  const stuck = place !== null && !canMove;
  return (
    <div className="editor-field">
      <span aria-hidden="true">{place === null ? label : `${label} (${percent}%)`}</span>
      <GestureSliderInput
        aria-label={label}
        aria-describedby={stuck ? hintId : undefined}
        min={0}
        max={100}
        step={1}
        value={percent}
        disabled={place === null || stuck}
        onPreviewValue={(value) => onMove(value / 100)}
        onCommit={onCommit}
      />
      {stuck ? (
        <span id={hintId} className="key-footnote">
          {stuckText}
        </span>
      ) : null}
    </div>
  );
}

export interface CoverFramingProps {
  base: CoverBase;
  /** Where the server drew the picture; null until the first preview. */
  place: Pick<CoverPreview, "x" | "focus_y" | "can_move_x" | "can_move_y"> | null;
  onMove: (patch: Framing) => void;
  onCommit: () => void;
}

/** Moving one way leaves the other automatic, so only the direction that was slid is stored. */
export function CoverFraming({ base, place, onMove, onCommit }: CoverFramingProps) {
  return (
    <>
      <MoveSlider
        label="Kiri-kanan"
        place={place && (base.x ?? place.x)}
        canMove={place?.can_move_x ?? false}
        onMove={(x) => onMove({ x })}
        onCommit={onCommit}
      />
      <MoveSlider
        label="Atas-bawah"
        place={place && (base.focus_y ?? place.focus_y)}
        canMove={place?.can_move_y ?? false}
        onMove={(focus_y) => onMove({ focus_y })}
        onCommit={onCommit}
      />
      <div className="editor-field">
        <span aria-hidden="true">{`Zoom (${base.zoom.toFixed(2).replace(".", ",")}x)`}</span>
        <GestureSliderInput
          aria-label="Zoom"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={ZOOM_STEP}
          value={base.zoom}
          onPreviewValue={(zoom) => onMove({ zoom })}
          onCommit={onCommit}
        />
      </div>
    </>
  );
}
