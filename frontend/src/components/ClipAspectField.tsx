import { useId, type CSSProperties } from "react";
import { CANVASES } from "../editor/canvas";

export interface ClipAspectFieldProps {
  value: string;
  onChange: (aspect: string) => void;
  disabled?: boolean;
}

/** Radio group picking the initial output aspect ratio of a project's clips. */
export function ClipAspectField({ value, onChange, disabled = false }: ClipAspectFieldProps) {
  const groupName = `${useId()}-clip-aspect`;

  return (
    <fieldset className="form-fieldset clip-aspect-field" disabled={disabled}>
      <legend className="caps">Rasio awal klip</legend>
      <div className="clip-aspect-grid" role="radiogroup" aria-label="Rasio awal klip">
        {CANVASES.map((canvas) => {
          const checked = canvas.id === value;
          const shapeStyle: CSSProperties & { "--canvas-ratio": string } = {
            aspectRatio: `${canvas.width} / ${canvas.height}`,
            "--canvas-ratio": String(canvas.width / canvas.height),
          };
          return (
            <label
              key={canvas.id}
              className={`clip-aspect-option${checked ? " is-selected" : ""}${disabled ? " is-disabled" : ""}`}
            >
              <input
                type="radio"
                className="sr-only"
                name={groupName}
                value={canvas.id}
                checked={checked}
                disabled={disabled}
                onChange={() => onChange(canvas.id)}
              />
              <span className="clip-aspect-shape-frame" aria-hidden="true">
                <span className="clip-aspect-shape" style={shapeStyle} />
              </span>
              <span className="clip-aspect-text">
                <span className="clip-aspect-id tabular">{canvas.id}</span>
                <span className="clip-aspect-note">{canvas.note}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
