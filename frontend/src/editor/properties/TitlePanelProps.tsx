import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFonts } from "../../api/system";
import { isRecord } from "../../lib/overlayEdit";
import { TITLE_PANEL_LOOK_LIST, readTitlePanel } from "../../lib/titlePanel";
import type { EditAction, EditDoc } from "../doc";
import type { KeywordStyleControls } from "../keyword/useKeywordStyle";
import { useTitleTyping } from "../keyword/useTitleTyping";
import { WordButtons } from "../library/keyword/WordButtons";
import { withPanelLook } from "../panelStyle";
import { selectableFontFamilies } from "../picker/FontPicker";

export interface TitlePanelPropsView {
  doc: EditDoc;
  hookOptions: string[];
  titleLanguage: string | null;
  locked: boolean;
  dispatch: (action: EditAction) => void;
  keywords: KeywordStyleControls;
  preview: (action: EditAction) => void;
  commit: () => void;
}

const DEBOUNCE_MS = 400;
const MIN_SIZE = 16;
const MAX_SIZE = 400;

/** Panel controls replacing ordinary hook properties whenever `title_panel.enabled` is true. */
export function TitlePanelProps({
  doc,
  hookOptions,
  titleLanguage,
  locked,
  dispatch,
  keywords,
  preview,
  commit,
}: TitlePanelPropsView) {
  const panel = readTitlePanel(doc.style);
  const hook = isRecord(doc.style.hook) ? doc.style.hook : {};
  const isTitleHidden = hook.enabled === false || !doc.hook_text.trim();
  const fontsQuery = useFonts();
  const fontOptions = useMemo(() => {
    const base = selectableFontFamilies(fontsQuery.data);
    return base.includes(panel.fontFamily) ? base : [panel.fontFamily, ...base];
  }, [fontsQuery.data, panel.fontFamily]);

  const [sizeDraft, setSizeDraft] = useState(String(panel.size));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleTyping = useTitleTyping(doc, titleLanguage);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => setSizeDraft(String(panel.size)), [panel.size]);
  useEffect(() => () => {
    if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null; commitRef.current(); }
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
    if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null; commitRef.current(); }
  };

  const toggleWord = useCallback(
    (index: number, word: string) => dispatch({ type: "toggleHookWord", index, word }),
    [dispatch],
  );

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Panel judul</h2>

      {isTitleHidden ? (
        <p className="key-footnote" role="status">
          Panel tidak tampil karena judul kosong atau dimatikan.
        </p>
      ) : null}

      <label className="editor-field">
        <span>Teks hook</span>
        <textarea
          rows={2}
          value={doc.hook_text}
          disabled={locked}
          onChange={(e) => {
            if (locked) return;
            preview(titleTyping.typed(e.target.value));
            if (timerRef.current !== null) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => {
              timerRef.current = null;
              commitRef.current();
            }, DEBOUNCE_MS);
          }}
          onBlur={() => {
            titleTyping.end();
            flushCommit();
          }}
        />
      </label>

      {hookOptions.length > 0 ? (
        <div className="editor-preset-list">
          <span className="editor-lib-subheading caps">Pilihan hook</span>
          {hookOptions.map((opt) => (
            <button
              key={opt}
              type="button"
              className={`editor-preset-btn${opt === doc.hook_text ? " is-active" : ""}`}
              disabled={locked}
              onClick={() => dispatch({ type: "setHookText", text: opt })}
            >
              {opt}
            </button>
          ))}
        </div>
      ) : null}

      <label className="editor-field">
        <span>Gaya panel</span>
        <select
          value={panel.look}
          disabled={locked}
          onChange={(e) => dispatch({ type: "replaceStyle", style: withPanelLook(doc.style, e.target.value) })}
        >
          {TITLE_PANEL_LOOK_LIST.map((look) => (
            <option key={look.id} value={look.id}>
              {look.name}
            </option>
          ))}
        </select>
      </label>

      <label className="editor-field">
        <span>Huruf</span>
        <select
          value={panel.fontFamily}
          disabled={locked}
          onChange={(e) => dispatch({ type: "setStyle", path: ["title_panel", "font_family"], value: e.target.value })}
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
              previewStyle(["title_panel", "size"], Math.min(MAX_SIZE, Math.round(num)));
            }
          }}
          onBlur={() => {
            const num = Number(sizeDraft);
            if (sizeDraft.trim() === "" || !Number.isFinite(num)) {
              setSizeDraft(String(panel.size));
              flushCommit();
              return;
            }
            const clamped = Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(num)));
            setSizeDraft(String(clamped));
            if (clamped !== panel.size) previewStyle(["title_panel", "size"], clamped);
            flushCommit();
          }}
        />
      </label>

      <label className="editor-field"><span>Warna latar</span><input type="color" value={panel.background} disabled={locked} onChange={(e) => previewStyle(["title_panel", "background"], e.target.value)} onBlur={flushCommit} /></label>
      <label className="editor-field"><span>Warna teks</span><input type="color" value={panel.color} disabled={locked} onChange={(e) => previewStyle(["title_panel", "color"], e.target.value)} onBlur={flushCommit} /></label>
      <label className="editor-field"><span>Warna penekanan</span><input type="color" value={panel.accent} disabled={locked} onChange={(e) => previewStyle(["title_panel", "accent"], e.target.value)} onBlur={flushCommit} /></label>

      <p className="key-footnote">Klik kata yang ingin diberi warna penekanan.</p>
      <WordButtons
        label="Kata judul bertanda"
        text={doc.hook_text}
        language={titleLanguage}
        marks={doc.hook_marks}
        locked={locked}
        onToggle={toggleWord}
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

      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() => dispatch({ type: "replaceStyle", style: withPanelLook(doc.style, null) })}
      >
        Matikan panel
      </button>
    </div>
  );
}
