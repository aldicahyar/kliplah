import type { EditAction, EditDoc } from "../doc";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import { TEXT_PRESETS } from "../textPresets";
import { TitlePanelLibrary } from "./TitlePanelLibrary";

export interface TextLibraryProps {
  doc?: EditDoc;
  language?: string | null;
  locked: boolean;
  playerTime: number;
  dispatch: (action: EditAction) => void;
  onSelect: (sel: Selection) => void;
  onOpenNames?: () => void;
}

export function TextLibrary({
  doc,
  language = null,
  locked,
  playerTime,
  dispatch,
  onSelect,
  onOpenNames,
}: TextLibraryProps) {
  return (
    <div className="editor-lib-section">
      {doc ? (
        <TitlePanelLibrary doc={doc} language={language} locked={locked} dispatch={dispatch} />
      ) : null}
      {onOpenNames ? (
        <div className="editor-names-entry">
          <button type="button" className="editor-btn" disabled={locked} onClick={onOpenNames}>
            Nama orang
          </button>
        </div>
      ) : null}
      <h2 className="editor-lib-heading caps">Preset teks</h2>
      <div className="editor-preset-list">
        {TEXT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="editor-preset-btn"
            disabled={locked}
            draggable={!locked}
            onDragStart={(e) => {
              if (locked) return;
              e.dataTransfer?.setData("application/x-kliplah-preset", preset.id);
            }}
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
