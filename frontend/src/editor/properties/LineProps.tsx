import { useEffect, useState } from "react";
import type { SubtitleLine } from "../../api/clips";
import { formatClock } from "../../lib/subtitleEdit";
import {
  ACTIVE_TYPE_OPTIONS,
  CAPTION_MODE_OPTIONS,
  WORD_TYPE_OPTIONS,
  coerceCaptionAnimation,
} from "../animationOptions";
import type { EditAction } from "../doc";

export interface LinePropsView {
  line: SubtitleLine;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  onOpenStyle: () => void;
}

export function LineProps({ line, locked, dispatch, onOpenStyle }: LinePropsView) {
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

      {(() => {
        const anim = line.animation;
        const modeVal = anim ? anim.mode : "inherit";
        const typeVal = anim?.type ?? "pop";
        const typeOpts = modeVal === "active" ? ACTIVE_TYPE_OPTIONS : WORD_TYPE_OPTIONS;
        return (
          <>
            <label className="editor-field">
              <span>Animasi baris</span>
              <select
                value={modeVal}
                disabled={locked}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "inherit") {
                    dispatch({ type: "setLineAnimation", id: line.id, animation: null });
                  } else {
                    const nextMode = val as "none" | "word" | "active";
                    dispatch({
                      type: "setLineAnimation",
                      id: line.id,
                      animation: coerceCaptionAnimation(nextMode, typeVal),
                    });
                  }
                }}
              >
                <option value="inherit">Ikuti klip</option>
                {CAPTION_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            {modeVal === "word" || modeVal === "active" ? (
              <label className="editor-field">
                <span>Jenis animasi baris</span>
                <select
                  value={coerceCaptionAnimation(modeVal, typeVal).type}
                  disabled={locked}
                  onChange={(e) =>
                    dispatch({
                      type: "setLineAnimation",
                      id: line.id,
                      animation: coerceCaptionAnimation(modeVal, e.target.value),
                    })
                  }
                >
                  {typeOpts.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </>
        );
      })()}

      <button type="button" className="editor-btn" onClick={onOpenStyle}>
        Gaya semua subtitel
      </button>
    </div>
  );
}
