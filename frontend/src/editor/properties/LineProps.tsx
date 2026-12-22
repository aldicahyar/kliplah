import { useEffect, useState } from "react";
import type { SubtitleLine } from "../../api/clips";
import { formatClock } from "../../lib/subtitleEdit";
import type { EditAction } from "../doc";
import { LineAnimationPickers } from "../picker/CaptionAnimationPickers";

export interface LinePropsView {
  line: SubtitleLine;
  docStyle: Record<string, unknown>;
  language: string | null;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  onOpenStyle: () => void;
}

export function LineProps({
  line,
  docStyle,
  language,
  locked,
  dispatch,
  onOpenStyle,
}: LinePropsView) {
  const [textDraft, setTextDraft] = useState(line.text);

  useEffect(() => {
    setTextDraft(line.text);
  }, [line.id, line.text]);

  const commitText = () => {
    const trimmed = textDraft.trim();
    if (!trimmed) {
      setTextDraft(line.text);
      return;
    }
    if (trimmed !== line.text) {
      dispatch({ type: "updateLine", id: line.id, text: trimmed });
    }
  };

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Baris subtitel</h2>

      <label className="editor-field">
        <span>Teks subtitel</span>
        <textarea
          rows={3}
          value={textDraft}
          disabled={locked}
          onChange={(e) => setTextDraft(e.target.value)}
          onBlur={commitText}
        />
      </label>

      <div className="editor-props-time-row">
        <span>{`Awal: ${formatClock(line.start)}`}</span>
        <div className="editor-props-nudges">
          <button
            type="button"
            className="editor-btn"
            aria-label="Kurangi awal 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "updateLine",
                id: line.id,
                start: Math.round((line.start - 0.1) * 1000) / 1000,
              })
            }
          >
            -
          </button>
          <button
            type="button"
            className="editor-btn"
            aria-label="Tambah awal 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "updateLine",
                id: line.id,
                start: Math.round((line.start + 0.1) * 1000) / 1000,
              })
            }
          >
            +
          </button>
        </div>
      </div>

      <div className="editor-props-time-row">
        <span>{`Akhir: ${formatClock(line.end)}`}</span>
        <div className="editor-props-nudges">
          <button
            type="button"
            className="editor-btn"
            aria-label="Kurangi akhir 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "updateLine",
                id: line.id,
                end: Math.round((line.end - 0.1) * 1000) / 1000,
              })
            }
          >
            -
          </button>
          <button
            type="button"
            className="editor-btn"
            aria-label="Tambah akhir 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "updateLine",
                id: line.id,
                end: Math.round((line.end + 0.1) * 1000) / 1000,
              })
            }
          >
            +
          </button>
        </div>
      </div>

      <LineAnimationPickers
        line={line}
        docStyle={docStyle}
        language={language}
        locked={locked}
        dispatch={dispatch}
      />

      <button type="button" className="editor-btn" onClick={onOpenStyle}>
        Gaya semua subtitel
      </button>
    </div>
  );
}
