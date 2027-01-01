import {
  TITLE_PANEL_LOOK_LIST,
  readTitlePanel,
  titlePanelLayout,
  type TitlePanelStyle,
} from "../../lib/titlePanel";
import { usePreviewFonts } from "../../lib/usePreviewFonts";
import { canvasFor } from "../canvas";
import type { EditAction, EditDoc } from "../doc";
import { markCharRanges } from "../keyword/textMarks";
import { withPanelLook } from "../panelStyle";
import { TitlePanelLayer } from "../stage/TitlePanelLayer";

export interface TitlePanelLibraryProps {
  doc: EditDoc;
  language: string | null;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

const FALLBACK_TITLE = "Judul klip";
const LOOK_FONTS = TITLE_PANEL_LOOK_LIST.map((look) => look.panel.font_family);

/** Title-panel gallery: "Tanpa panel" plus the ten paired panel looks. */
export function TitlePanelLibrary({ doc, language, locked, dispatch }: TitlePanelLibraryProps) {
  usePreviewFonts(LOOK_FONTS);
  const current = readTitlePanel(doc.style);
  const canvas = canvasFor(doc.aspect);
  const titleText = doc.hook_text.trim() ? doc.hook_text : FALLBACK_TITLE;
  const markRanges = doc.hook_text.trim()
    ? markCharRanges(
        doc.hook_text,
        doc.hook_marks.map((mark) => mark.i),
        language,
      )
    : [];

  return (
    <div className="editor-title-panel-library">
      <h2 className="editor-lib-heading caps">Panel judul</h2>
      <p className="key-footnote">Judul tampil di atas gambar sepanjang klip.</p>
      <div className="editor-preset-list" role="group" aria-label="Panel judul">
        <button
          type="button"
          className={`editor-preset-btn${!current.enabled ? " is-active" : ""}`}
          aria-pressed={!current.enabled}
          disabled={locked}
          onClick={() => dispatch({ type: "replaceStyle", style: withPanelLook(doc.style, null) })}
        >
          Tanpa panel
        </button>
        {TITLE_PANEL_LOOK_LIST.map((look) => {
          const isActive = current.enabled && current.look === look.id;
          const previewPanel: TitlePanelStyle = {
            enabled: true,
            look: look.id,
            fontFamily: look.panel.font_family,
            size: look.panel.size,
            background: look.panel.background,
            color: look.panel.color,
            accent: look.panel.accent,
          };
          const layout = titlePanelLayout(titleText, previewPanel, canvas, language, markRanges.length > 0);
          return (
            <button
              key={look.id}
              type="button"
              className={`editor-preset-btn editor-panel-tile${isActive ? " is-active" : ""}`}
              aria-pressed={isActive}
              disabled={locked}
              onClick={() => dispatch({ type: "replaceStyle", style: withPanelLook(doc.style, look.id) })}
            >
              {layout ? (
                <span
                  aria-hidden="true"
                  style={{
                    position: "relative",
                    display: "block",
                    width: "100%",
                    aspectRatio: `${canvas.width} / ${Math.max(1, layout.height + 44)}`,
                    overflow: "hidden",
                    borderRadius: 4,
                    background: "#1b1d20",
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      aspectRatio: `${canvas.width} / ${canvas.height}`,
                    }}
                  >
                    <TitlePanelLayer layout={layout} panel={previewPanel} markRanges={markRanges} canvas={canvas} />
                  </span>
                </span>
              ) : null}
              <span className="editor-preset-name">{look.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
