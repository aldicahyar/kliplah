import { useEffect, useMemo, useRef, useState } from "react";
import { useFonts } from "../../api/system";
import { readInOutAnimation } from "../../lib/overlayEdit";
import { readTitlePanel } from "../../lib/titlePanel";
import type { EditAction, EditDoc } from "../doc";
import { titleMarks } from "../keyword/titleMarks";
import type { KeywordStyleControls } from "../keyword/useKeywordStyle";
import { useTitleTyping } from "../keyword/useTitleTyping";
import { selectableFontFamilies } from "../picker/FontPicker";
import { InOutAnimationPickers } from "../picker/InOutAnimationPickers";
import { HookSample } from "../picker/TextOverlaySample";
import { sampleOverlayText } from "../picker/animationSample";
import {
  BoxControls,
  DEFAULT_STYLE_BOX,
  readBoxControlValues,
} from "./BoxControls";
import { GlowControls, readGlowValues } from "./GlowControls";
import { HookMarkColor } from "./HookMarkColor";
import { ShadowControls, readShadowValues } from "./ShadowControls";
import { TitlePanelProps } from "./TitlePanelProps";

export interface HookPropsView {
  doc: EditDoc;
  hookOptions: string[];
  language: string | null;
  /** Language that splits the title into words. */
  titleLanguage: string | null;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  keywords: KeywordStyleControls;
  preview: (a: EditAction) => void;
  commit: () => void;
}

const DEBOUNCE_MS = 400;

export function HookProps({
  doc,
  hookOptions,
  language,
  titleLanguage,
  locked,
  dispatch,
  keywords,
  preview,
  commit,
}: HookPropsView) {
  const hook = (doc.style.hook as Record<string, unknown> | undefined) ?? {};
  const panel = readTitlePanel(doc.style);
  const hookFont = typeof hook.font_family === "string" && hook.font_family ? hook.font_family : "";
  const fontsQuery = useFonts();
  const fontOptions = useMemo(() => {
    const base = selectableFontFamilies(fontsQuery.data);
    return hookFont && !base.includes(hookFont) ? [hookFont, ...base] : base;
  }, [fontsQuery.data, hookFont]);
  const pos = (hook.position as Record<string, unknown> | undefined) ?? {};
  const boxValues = readBoxControlValues(hook.box, DEFAULT_STYLE_BOX, true);
  const anim = readInOutAnimation(hook.animation);
  const isFullDuration = hook.duration === "full";
  const durationNum = typeof hook.duration === "number" ? hook.duration : 3;
  const hookSize = typeof hook.size === "number" ? hook.size : 64;
  const markColor = typeof hook.mark_color === "string" ? hook.mark_color : null;
  const offsetY = typeof pos.offset_y === "number" ? pos.offset_y : 120;

  const [durDraft, setDurDraft] = useState(String(durationNum));
  const [sizeDraft, setSizeDraft] = useState(String(hookSize));
  const [offsetDraft, setOffsetDraft] = useState(String(offsetY));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleTyping = useTitleTyping(doc, titleLanguage);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    setDurDraft(String(durationNum));
  }, [durationNum]);

  useEffect(() => {
    setSizeDraft(String(hookSize));
  }, [hookSize]);

  useEffect(() => {
    setOffsetDraft(String(offsetY));
  }, [offsetY]);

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

  if (panel.enabled) {
    return (
      <TitlePanelProps
        doc={doc}
        hookOptions={hookOptions}
        titleLanguage={titleLanguage}
        locked={locked}
        dispatch={dispatch}
        keywords={keywords}
        preview={preview}
        commit={commit}
      />
    );
  }

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Hook</h2>

      <label className="editor-field">
        <span>Huruf judul</span>
        <select
          value={hookFont}
          disabled={locked}
          onChange={(e) =>
            dispatch({
              type: "setStyle",
              path: ["hook", "font_family"],
              value: e.target.value || null,
            })
          }
        >
          <option value="">Sama dengan subtitel</option>
          {fontOptions.map((family) => (
            <option key={family} value={family}>
              {family}
            </option>
          ))}
        </select>
      </label>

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

      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={isFullDuration}
          disabled={locked}
          onChange={(e) =>
            dispatch({
              type: "setStyle",
              path: ["hook", "duration"],
              value: e.target.checked ? "full" : 3,
            })
          }
        />
        <span>Sepanjang klip</span>
      </label>

      {!isFullDuration ? (
        <label className="editor-field">
          <span>Durasi hook (detik)</span>
          <input
            type="number"
            min={0.5}
            max={60}
            step={0.5}
            value={durDraft}
            disabled={locked}
            onChange={(e) => {
              const raw = e.target.value;
              setDurDraft(raw);
              if (raw.trim() === "") return;
              const num = Number(raw);
              if (Number.isFinite(num) && num >= 0.5) {
                previewStyle(["hook", "duration"], Math.min(60, num));
              }
            }}
            onBlur={() => {
              const num = Number(durDraft);
              if (durDraft.trim() === "" || !Number.isFinite(num)) {
                setDurDraft(String(durationNum));
                flushCommit();
                return;
              }
              const clamped = Math.max(0.5, Math.min(60, num));
              setDurDraft(String(clamped));
              if (clamped !== durationNum) previewStyle(["hook", "duration"], clamped);
              flushCommit();
            }}
          />
        </label>
      ) : null}

      <label className="editor-field">
        <span>Ukuran hook</span>
        <input
          type="number"
          min={20}
          max={160}
          value={sizeDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setSizeDraft(raw);
            if (raw.trim() === "") return;
            const num = Number(raw);
            if (Number.isFinite(num) && num >= 20) {
              previewStyle(["hook", "size"], Math.min(160, Math.round(num)));
            }
          }}
          onBlur={() => {
            const num = Number(sizeDraft);
            if (sizeDraft.trim() === "" || !Number.isFinite(num)) {
              setSizeDraft(String(hookSize));
              flushCommit();
              return;
            }
            const clamped = Math.max(20, Math.min(160, Math.round(num)));
            setSizeDraft(String(clamped));
            if (clamped !== hookSize) previewStyle(["hook", "size"], clamped);
            flushCommit();
          }}
        />
      </label>

      <label className="editor-field">
        <span>Warna hook</span>
        <input
          type="color"
          value={typeof hook.color === "string" ? hook.color : "#FFFFFF"}
          disabled={locked}
          onChange={(e) => previewStyle(["hook", "color"], e.target.value)}
          onBlur={flushCommit}
        />
      </label>

      <HookMarkColor
        doc={doc}
        color={markColor}
        language={titleLanguage}
        locked={locked}
        dispatch={dispatch}
        keywords={keywords}
        onColor={previewStyle}
        onColorDone={flushCommit}
      />

      <label className="editor-field">
        <span>Warna garis tepi</span>
        <input
          type="color"
          value={typeof hook.outline_color === "string" ? hook.outline_color : "#000000"}
          disabled={locked}
          onChange={(e) => previewStyle(["hook", "outline_color"], e.target.value)}
          onBlur={flushCommit}
        />
      </label>

      <label className="editor-field">
        <span>Posisi vertikal</span>
        <select
          value={typeof pos.anchor === "string" ? pos.anchor : "top"}
          disabled={locked}
          onChange={(e) => {
            const nextAnchor = e.target.value;
            const min = nextAnchor === "middle" ? -900 : 0;
            const max = nextAnchor === "middle" ? 900 : 800;
            const clampedOffset = Math.max(min, Math.min(max, Math.round(offsetY)));
            dispatch({
              type: "setStyle",
              path: ["hook", "position"],
              value: { anchor: nextAnchor, offset_y: clampedOffset },
            });
          }}
        >
          <option value="top">Atas</option>
          <option value="middle">Tengah</option>
          <option value="bottom">Bawah</option>
        </select>
      </label>

      <label className="editor-field">
        <span>Jarak tepi (px)</span>
        <input
          type="number"
          min={pos.anchor === "middle" ? -900 : 0}
          max={pos.anchor === "middle" ? 900 : 800}
          value={offsetDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setOffsetDraft(raw);
            if (raw.trim() === "" || raw === "-") return;
            const num = Number(raw);
            if (Number.isFinite(num)) {
              const min = pos.anchor === "middle" ? -900 : 0;
              const max = pos.anchor === "middle" ? 900 : 800;
              previewStyle(["hook", "position", "offset_y"], Math.max(min, Math.min(max, num)));
            }
          }}
          onBlur={() => {
            const min = pos.anchor === "middle" ? -900 : 0;
            const max = pos.anchor === "middle" ? 900 : 800;
            const num = Number(offsetDraft);
            if (offsetDraft.trim() === "" || offsetDraft === "-" || !Number.isFinite(num)) {
              setOffsetDraft(String(offsetY));
              flushCommit();
              return;
            }
            const clamped = Math.max(min, Math.min(max, Math.round(num)));
            setOffsetDraft(String(clamped));
            if (clamped !== offsetY) previewStyle(["hook", "position", "offset_y"], clamped);
            flushCommit();
          }}
        />
      </label>

      <BoxControls
        box={boxValues}
        allowWidth={true}
        locked={locked}
        onPreview={(key, value) =>
          preview({ type: "setStyle", path: ["hook", "box", key], value })
        }
        onCommit={(key, value) => {
          if (key === "enabled" || key === "width" || key === "filled") {
            dispatch({ type: "setStyle", path: ["hook", "box", key], value });
          } else {
            commit();
          }
        }}
      />
      <ShadowControls
        shadow={readShadowValues(hook.shadow)}
        locked={locked}
        onPreview={(key, value) => preview({ type: "setStyle", path: ["hook", "shadow", key], value })}
        onCommit={(key, value) => {
          if (key === "enabled") {
            dispatch({ type: "setStyle", path: ["hook", "shadow", key], value });
          } else {
            commit();
          }
        }}
      />
      <GlowControls
        glow={readGlowValues(hook.glow)}
        locked={locked}
        onPreview={(key, value) => preview({ type: "setStyle", path: ["hook", "glow", key], value })}
        onCommit={(key, value) => {
          if (key === "enabled") {
            dispatch({ type: "setStyle", path: ["hook", "glow", key], value });
          } else {
            commit();
          }
        }}
      />

      <InOutAnimationPickers
        subject="hook"
        inValue={anim.in}
        outValue={anim.out}
        locked={locked}
        renderSample={(direction, type, timeS) => (
          <HookSample
            docStyle={doc.style}
            text={sampleOverlayText(doc.hook_text, language, "Contoh hook")}
            marks={titleMarks(doc.hook_text, doc.hook_marks, markColor, titleLanguage)}
            direction={direction}
            type={type}
            timeS={timeS}
          />
        )}
        onChange={(value) => dispatch({ type: "setStyle", path: ["hook", "animation"], value })}
      />
    </div>
  );
}
