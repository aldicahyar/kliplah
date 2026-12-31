import { useId, useState } from "react";
import type { SubtitleLine } from "../../../api/clips";
import type { EditAction } from "../../doc";
import { LineColorField } from "../../properties/LineColorField";

export interface LineColorButtonProps {
  line: SubtitleLine;
  /** Position of the line in the clip, counted from 1. */
  number: number;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

/** Small button in the subtitle list that opens the colors of its line. */
export function LineColorButton({ line, number, locked, dispatch }: LineColorButtonProps) {
  const [isOpen, setIsOpen] = useState(false);
  const fieldId = useId();
  const label = `Warna baris ${number}`;
  return (
    <>
      <button
        type="button"
        className="editor-btn line-color-toggle"
        aria-label={label}
        aria-expanded={isOpen}
        aria-controls={isOpen ? fieldId : undefined}
        disabled={locked}
        onClick={() => setIsOpen((open) => !open)}
      >
        <span className="line-color-dot" style={{ backgroundColor: line.color ?? "transparent" }} aria-hidden="true" />
        Warna
      </button>
      {isOpen ? (
        <div id={fieldId} className="line-color-panel">
          <LineColorField
            label={`Pilihan warna baris ${number}`}
            color={line.color}
            locked={locked}
            onPick={(color) => dispatch({ type: "setLineColor", id: line.id, color })}
          />
        </div>
      ) : null}
    </>
  );
}
