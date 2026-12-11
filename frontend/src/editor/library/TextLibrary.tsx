import type { EditAction } from "../doc";
import type { Selection } from "../selection";
import { TEXT_PRESETS } from "../textPresets";

export interface TextLibraryProps {
  locked: boolean;
  playerTime: number;
  dispatch: (action: EditAction) => void;
  onSelect: (sel: Selection) => void;
}

function nextOverlayId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function TextLibrary({
  locked,
  playerTime,
  dispatch,
  onSelect,
}: TextLibraryProps) {
  return (
    <div className="editor-lib-section">
      <h2 className="editor-lib-heading caps">Preset teks</h2>
      <div className="editor-preset-list">
        {TEXT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="editor-preset-btn"
            disabled={locked}
            onClick={() => {
              const id = nextOverlayId();
              dispatch({ type: "addLabel", t: playerTime, preset, id });
              onSelect({ kind: "overlay", id });
            }}
          >
            <span className="editor-preset-name">{preset.name}</span>
            <span className="key-footnote">{`${preset.style.size ?? 56}px`}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
