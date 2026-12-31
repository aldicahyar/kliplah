import { useCallback } from "react";
import type { EditAction, EditDoc } from "../doc";
import type { KeywordStyleControls } from "../keyword/useKeywordStyle";
import { WordButtons } from "../library/keyword/WordButtons";

const DEFAULT_MARK_COLOR = "#E53935";
const MARK_COLOR_PATH = ["hook", "mark_color"];

export interface HookMarkColorProps {
  doc: EditDoc;
  /** Null while the title has one color. */
  color: string | null;
  /** Language that splits the title into words. */
  language: string | null;
  locked: boolean;
  dispatch: (action: EditAction) => void;
  keywords: KeywordStyleControls;
  /** Shows a color while it is being picked, `onColorDone` closes that step. */
  onColor: (path: string[], value: string) => void;
  onColorDone: () => void;
}

/** Second color of a title and the words that get it. */
export function HookMarkColor({
  doc, color, language, locked, dispatch, keywords, onColor, onColorDone,
}: HookMarkColorProps) {
  const toggle = useCallback(
    (index: number, word: string) => dispatch({ type: "toggleHookWord", index, word }),
    [dispatch],
  );
  return (
    <>
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={color !== null}
          disabled={locked}
          onChange={(e) =>
            dispatch({ type: "setStyle", path: MARK_COLOR_PATH, value: e.target.checked ? DEFAULT_MARK_COLOR : null })
          }
        />
        <span>Warna kedua</span>
      </label>
      {color !== null ? (
        <>
          <label className="editor-field">
            <span>Warna kata bertanda</span>
            <input
              type="color"
              value={color}
              disabled={locked}
              onChange={(e) => onColor(MARK_COLOR_PATH, e.target.value)}
              onBlur={onColorDone}
            />
          </label>
          <p className="key-footnote">Klik kata yang ingin diberi warna kedua.</p>
          <WordButtons
            label="Kata judul berwarna kedua"
            text={doc.hook_text}
            language={language}
            marks={doc.hook_marks}
            locked={locked}
            onToggle={toggle}
          />
          {doc.hook_marks.length === 0 && doc.hook_text.trim() ? (
            <button
              type="button"
              className="editor-btn"
              disabled={locked || keywords.busy}
              onClick={() => keywords.suggestNow("hook")}
            >
              Tandai otomatis
            </button>
          ) : null}
        </>
      ) : null}
    </>
  );
}
