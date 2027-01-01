import { useEffect, useMemo, useRef, useState } from "react";
import { useFonts } from "../../api/system";
import { readNameLabel } from "../../lib/nameLabel";
import { isRecord } from "../../lib/overlayEdit";
import { TITLE_PANEL_LOOKS } from "../../lib/titlePanel";
import type { EditAction, EditDoc } from "../doc";
import { selectableFontFamilies } from "../picker/FontPicker";

export interface NameLabelPropsView {
  doc: EditDoc;
  locked: boolean;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
  onOpenNames?: () => void;
}

const DEBOUNCE_MS = 400;
const MIN_SIZE = 16;
const MAX_SIZE = 200;

/** Property panel for the person-name label appearance and automatic placement reset. */
export function NameLabelProps({
  doc,
  locked,
  dispatch,
  preview,
  commit,
  onOpenNames,
}: NameLabelPropsView) {
  const label = readNameLabel(doc.style);
  const lookDefaultBg = TITLE_PANEL_LOOKS.get(label.look)?.name_label.background ?? "#FFFFFF";
  const fontsQuery = useFonts();
  const fontOptions = useMemo(() => {
    const base = selectableFontFamilies(fontsQuery.data);
    return base.includes(label.fontFamily) ? base : [label.fontFamily, ...base];
  }, [fontsQuery.data, label.fontFamily]);

  const [sizeDraft, setSizeDraft] = useState(String(label.size));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    setSizeDraft(String(label.size));
  }, [label.size]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        commitRef.current();
      }
    };
  }, []);

  const previewStyle = (path: string[], value: unknown) => {
    if (locked) return;
    preview({ type: "setStyle", path, value });
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      commitRef.current();
    }, DEBOUNCE_MS);
  };

  const flushCommit = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      commitRef.current();
    }
  };

  const resetPosition = () => {
    const raw = isRecord(doc.style.name_label) ? doc.style.name_label : {};
    dispatch({
      type: "replaceStyle",
      style: { ...doc.style, name_label: { ...raw, x: null, y: null } },
    });
  };

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Label nama</h2>

      <label className="editor-field">
        <span>Huruf</span>
        <select
          value={label.fontFamily}
          disabled={locked}
          onChange={(e) => dispatch({ type: "setStyle", path: ["name_label", "font_family"], value: e.target.value })}
        >
          {fontOptions.map((family) => (
            <option key={family} value={family}>
              {family}
            </option>
          ))}
        </select>
      </label>

      <label className="editor-field">
        <span>Ukuran</span>
        <input
          type="number"
          min={MIN_SIZE}
          max={MAX_SIZE}
          value={sizeDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setSizeDraft(raw);
            const num = Number(raw);
            if (raw.trim() !== "" && Number.isFinite(num) && num >= MIN_SIZE) {
              previewStyle(["name_label", "size"], Math.min(MAX_SIZE, Math.round(num)));
            }
          }}
          onBlur={() => {
            const num = Number(sizeDraft);
            if (sizeDraft.trim() === "" || !Number.isFinite(num)) {
              setSizeDraft(String(label.size));
              flushCommit();
              return;
            }
            const clamped = Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(num)));
            setSizeDraft(String(clamped));
            if (clamped !== label.size) previewStyle(["name_label", "size"], clamped);
            flushCommit();
          }}
        />
      </label>

      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={label.background === null}
          disabled={locked}
          onChange={(e) =>
            dispatch({
              type: "setStyle",
              path: ["name_label", "background"],
              value: e.target.checked ? null : lookDefaultBg,
            })
          }
        />
        <span>Tanpa latar</span>
      </label>

      {label.background !== null ? (
        <label className="editor-field">
          <span>Warna latar</span>
          <input
            type="color"
            value={label.background}
            disabled={locked}
            onChange={(e) => previewStyle(["name_label", "background"], e.target.value)}
            onBlur={flushCommit}
          />
        </label>
      ) : null}

      <label className="editor-field">
        <span>Warna teks</span>
        <input
          type="color"
          value={label.color}
          disabled={locked}
          onChange={(e) => previewStyle(["name_label", "color"], e.target.value)}
          onBlur={flushCommit}
        />
      </label>

      <label className="editor-field">
        <span>Warna garis</span>
        <input
          type="color"
          value={label.accent}
          disabled={locked}
          onChange={(e) => previewStyle(["name_label", "accent"], e.target.value)}
          onBlur={flushCommit}
        />
      </label>

      <button type="button" className="editor-btn" disabled={locked} onClick={resetPosition}>
        Letak otomatis
      </button>

      {onOpenNames ? (
        <button type="button" className="editor-btn" disabled={locked} onClick={onOpenNames}>
          Ubah nama
        </button>
      ) : null}
    </div>
  );
}
