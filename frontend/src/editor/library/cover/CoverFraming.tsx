import { useId } from "react";
import type { CoverPreview } from "../../../api/cover";
import { COVER_TABLE, type CoverBase, type CoverFraming as Framing } from "../../cover/coverDoc";
import type { EditAction } from "../../doc";
import { GestureSliderInput } from "../../properties/SliderField";

const [MIN_ZOOM, MAX_ZOOM] = COVER_TABLE.limits.zoom;
const ZOOM_STEP = 0.05;

interface MoveSliderProps {
  label: string;
  /** Share of the room to move, from 0 to 1; null until the first preview tells where it is. */
  place: number | null;
  canMove: boolean;
  onMove: (place: number) => void;
  onCommit: () => void;
}

function MoveSlider({ label, place, canMove, onMove, onCommit }: MoveSliderProps) {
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
          Perbesar zoom untuk menggeser.
        </span>
      ) : null}
    </div>
  );
}

export interface CoverFramingProps {
  base: CoverBase;
  coverPreview: CoverPreview | null;
  preview: (action: EditAction) => void;
  commit: () => void;
}

/** Moving one way leaves the other automatic, so only the direction that was slid is stored. */
export function CoverFraming({ base, coverPreview, preview, commit }: CoverFramingProps) {
  const place = (patch: Framing) => preview({ type: "patchCoverBase", patch });
  return (
    <>
      <MoveSlider
        label="Kiri-kanan"
        place={coverPreview && (base.x ?? coverPreview.x)}
        canMove={coverPreview?.can_move_x ?? false}
        onMove={(x) => place({ x })}
        onCommit={commit}
      />
      <MoveSlider
        label="Atas-bawah"
        place={coverPreview && (base.focus_y ?? coverPreview.focus_y)}
        canMove={coverPreview?.can_move_y ?? false}
        onMove={(focus_y) => place({ focus_y })}
        onCommit={commit}
      />
      <div className="editor-field">
        <span aria-hidden="true">{`Zoom (${base.zoom.toFixed(2).replace(".", ",")}x)`}</span>
        <GestureSliderInput
          aria-label="Zoom"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={ZOOM_STEP}
          value={base.zoom}
          onPreviewValue={(zoom) => place({ zoom })}
          onCommit={commit}
        />
      </div>
    </>
  );
}
