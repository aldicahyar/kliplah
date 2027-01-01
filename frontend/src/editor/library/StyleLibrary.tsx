import { useEffect, useMemo, useRef, useState } from "react";
import { useSaveClipAsTemplate, type SubtitleLine } from "../../api/clips";
import { ApiError } from "../../api/client";
import { useFonts, useStyleTemplates } from "../../api/system";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { isKeywordStyle } from "../keyword/keywordDoc";
import type { KeywordStyleControls } from "../keyword/useKeywordStyle";
import { SubtitleAnimationPickers } from "../picker/CaptionAnimationPickers";
import {
  FontPickerButton,
  selectableFontFamilies,
  type FontPickerOption,
} from "../picker/FontPicker";
import {
  BoxControls,
  DEFAULT_STYLE_BOX,
  readBoxControlValues,
} from "../properties/BoxControls";
import { EmphasisControls } from "../properties/EmphasisControls";
import { GlowControls, readGlowValues } from "../properties/GlowControls";
import { ShadowControls, readShadowValues } from "../properties/ShadowControls";
import { KeywordAi } from "./keyword/KeywordAi";
import { KeywordPanel } from "./keyword/KeywordPanel";
import { StylePresetGallery } from "./StylePresetGallery";
import { useNotice } from "../../components/notice/NoticeProvider";
import { keepPanel } from "../panelStyle";
import { keepSourceLabel } from "../sourceLabel";

export interface StyleLibraryProps {
  clipId: string;
  doc: EditDoc;
  ctx: DocContext;
  /** Line whose words the animation samples show. */
  sampleLine: SubtitleLine | null;
  language: string | null;
  locked: boolean;
  projectStyle: Record<string, unknown>;
  keywords: KeywordStyleControls;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

const DEBOUNCE_MS = 400;
/** Same default as `Style.font_family` on the server. */
const DEFAULT_FONT_FAMILY = "Montserrat ExtraBold";

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function getStr(obj: Record<string, unknown>, path: string[], fallback: string): string {
  let cur: unknown = obj;
  for (const k of path) {
    if (!isRecord(cur)) return fallback;
    cur = cur[k];
  }
  return typeof cur === "string" ? cur : fallback;
}

function getNum(obj: Record<string, unknown>, path: string[], fallback: number): number {
  let cur: unknown = obj;
  for (const k of path) {
    if (!isRecord(cur)) return fallback;
    cur = cur[k];
  }
  return typeof cur === "number" && Number.isFinite(cur) ? cur : fallback;
}

function getBool(obj: Record<string, unknown>, path: string[], fallback: boolean): boolean {
  let cur: unknown = obj;
  for (const k of path) {
    if (!isRecord(cur)) return fallback;
    cur = cur[k];
  }
  return typeof cur === "boolean" ? cur : fallback;
}

export function StyleLibrary({
  clipId,
  doc,
  ctx,
  sampleLine,
  language,
  locked,
  projectStyle,
  keywords,
  dispatch,
  preview,
  commit,
}: StyleLibraryProps) {
  const fontsQuery = useFonts();
  const templatesQuery = useStyleTemplates();
  const saveTemplateMutation = useSaveClipAsTemplate();

  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const { pushNotice } = useNotice();
  const [templateErr, setTemplateErr] = useState<string | null>(null);
  const subSize = getNum(doc.style, ["subtitle", "size"], 56);
  const hookSize = getNum(doc.style, ["hook", "size"], 64);
  const [subSizeDraft, setSubSizeDraft] = useState(String(subSize));
  const [hookSizeDraft, setHookSizeDraft] = useState(String(hookSize));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    setSubSizeDraft(String(subSize));
  }, [subSize]);

  useEffect(() => {
    setHookSizeDraft(String(hookSize));
  }, [hookSize]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        commitRef.current();
      }
    };
  }, []);

  const previewDebounced = (path: string[], value: unknown) => {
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

  const templates = Array.isArray(templatesQuery.data) ? templatesQuery.data : [];
  const subObj = isRecord(doc.style.subtitle) ? doc.style.subtitle : {};
  const subBoxValues = readBoxControlValues(subObj.box, DEFAULT_STYLE_BOX, true);
  const mainFont = getStr(doc.style, ["font_family"], DEFAULT_FONT_FAMILY);
  const selectableFonts = useMemo(() => selectableFontFamilies(fontsQuery.data), [fontsQuery.data]);
  const mainFontOptions = useMemo<FontPickerOption[]>(
    () => selectableFonts.map((family) => ({ value: family, label: family, previewFamily: family })),
    [selectableFonts],
  );
  const mainFontEmptyMessage = fontsQuery.isPending
    ? "Memuat daftar huruf..."
    : fontsQuery.isError
      ? "Daftar huruf gagal dimuat."
      : "Tidak ada huruf tersedia.";
  const mainFontEmptyRole = fontsQuery.isError ? "alert" : "status";
  const hasSweepLine = doc.subtitles.some(
    (line) => line.animation?.mode === "active" && line.animation?.type === "sweep",
  );

  const handleApplyTemplate = () => {
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl || locked) return;
    dispatch({
      type: "replaceStyle",
      style: keepPanel(
        keepSourceLabel((tpl.style ?? {}) as Record<string, unknown>, doc.style),
        doc.style,
      ),
    });
    pushNotice({ message: `Templat "${tpl.name}" diterapkan.` });
    setTemplateErr(null);
  };

  const handleSaveTemplate = async () => {
    const name = templateName.trim();
    if (!name || locked) return;
    setTemplateErr(null);
    try {
      await saveTemplateMutation.mutateAsync({ clipId, name });
      setTemplateName("");
      pushNotice({ message: `Disimpan sebagai templat "${name}".` });
    } catch (err) {
      setTemplateErr(err instanceof ApiError ? err.message : "Gagal menyimpan templat.");
    }
  };

  return (
    <div className="editor-lib-section">
      <StylePresetGallery docStyle={doc.style} locked={locked} onApplyStyle={keywords.applyStyle} />

      <h2 className="editor-lib-heading caps">Huruf</h2>
      <FontPickerButton
        label="Jenis huruf"
        title="Pilih jenis huruf"
        description="Dipakai untuk subtitel, hook, dan label teks klip."
        options={mainFontOptions}
        value={mainFont}
        disabled={locked}
        emptyMessage={mainFontEmptyMessage}
        emptyRole={mainFontEmptyRole}
        onPick={(value) => dispatch({ type: "setStyle", path: ["font_family"], value })}
      />

      <h2 className="editor-lib-heading caps">Subtitel</h2>
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={getBool(doc.style, ["subtitle", "enabled"], true)}
          disabled={locked}
          onChange={(e) =>
            dispatch({
              type: "setStyle",
              path: ["subtitle", "enabled"],
              value: e.target.checked,
            })
          }
        />
        <span>Tampilkan subtitel</span>
      </label>
      <SubtitleAnimationPickers
        docStyle={doc.style}
        sampleLine={sampleLine}
        language={language}
        locked={locked}
        onApplyStyle={keywords.applyStyle}
        dispatch={dispatch}
      />
      {isKeywordStyle(doc.style) ? (
        <>
          <KeywordPanel subtitles={doc.subtitles} locked={locked} keywords={keywords} />
          <KeywordAi clipId={clipId} doc={doc} ctx={ctx} locked={locked} dispatch={dispatch} />
        </>
      ) : null}
      <label className="editor-field">
        <span>Ukuran subtitel</span>
        <input
          type="number"
          min={20}
          max={140}
          value={subSizeDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setSubSizeDraft(raw);
            if (raw.trim() === "") return;
            const num = Number(raw);
            if (Number.isFinite(num) && num >= 20) {
              previewDebounced(["subtitle", "size"], Math.min(140, Math.round(num)));
            }
          }}
          onBlur={() => {
            const num = Number(subSizeDraft);
            if (subSizeDraft.trim() === "" || !Number.isFinite(num)) {
              setSubSizeDraft(String(subSize));
              flushCommit();
              return;
            }
            const clamped = Math.max(20, Math.min(140, Math.round(num)));
            setSubSizeDraft(String(clamped));
            if (clamped !== subSize) previewDebounced(["subtitle", "size"], clamped);
            flushCommit();
          }}
        />
      </label>
      <label className="editor-field">
        <span>Warna subtitel</span>
        <input
          type="color"
          value={getStr(doc.style, ["subtitle", "color"], "#FFFFFF")}
          disabled={locked}
          onChange={(e) => previewDebounced(["subtitle", "color"], e.target.value)}
          onBlur={flushCommit}
        />
      </label>
      {doc.subtitles.some((line) => line.color) ? (
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => dispatch({ type: "clearLineColors" })}
        >
          Kosongkan warna semua baris
        </button>
      ) : null}
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={getBool(doc.style, ["subtitle", "uppercase"], false)}
          disabled={locked}
          onChange={(e) =>
            dispatch({
              type: "setStyle",
              path: ["subtitle", "uppercase"],
              value: e.target.checked,
            })
          }
        />
        <span>Huruf kapital</span>
      </label>
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={getBool(doc.style, ["subtitle", "speaker_emoji"], false)}
          disabled={locked}
          onChange={(e) =>
            dispatch({
              type: "setStyle",
              path: ["subtitle", "speaker_emoji"],
              value: e.target.checked,
            })
          }
        />
        <span>Emoji pembicara</span>
      </label>
      <BoxControls
        box={subBoxValues}
        allowWidth={true}
        locked={locked}
        onPreview={(key, value) =>
          preview({ type: "setStyle", path: ["subtitle", "box", key], value })
        }
        onCommit={(key, value) => {
          if (key === "enabled" || key === "width" || key === "filled") {
            dispatch({ type: "setStyle", path: ["subtitle", "box", key], value });
          } else {
            commit();
          }
        }}
      />
      <EmphasisControls
        subtitle={subObj}
        fonts={selectableFonts}
        mainFont={mainFont}
        hasSweepLine={hasSweepLine}
        locked={locked}
        onPreview={(path, value) => preview({ type: "setStyle", path: ["subtitle", ...path], value })}
        onCommit={(path, value) => {
          const leaf = path[path.length - 1];
          if (leaf === "enabled" || leaf === "highlight_font") {
            dispatch({ type: "setStyle", path: ["subtitle", ...path], value });
          } else {
            commit();
          }
        }}
      />
      <ShadowControls
        shadow={readShadowValues(subObj.shadow)}
        locked={locked}
        onPreview={(key, value) => preview({ type: "setStyle", path: ["subtitle", "shadow", key], value })}
        onCommit={(key, value) => {
          if (key === "enabled") {
            dispatch({ type: "setStyle", path: ["subtitle", "shadow", key], value });
          } else {
            commit();
          }
        }}
      />
      <GlowControls
        glow={readGlowValues(subObj.glow)}
        locked={locked}
        onPreview={(key, value) => preview({ type: "setStyle", path: ["subtitle", "glow", key], value })}
        onCommit={(key, value) => {
          if (key === "enabled") {
            dispatch({ type: "setStyle", path: ["subtitle", "glow", key], value });
          } else {
            commit();
          }
        }}
      />

      <h2 className="editor-lib-heading caps">Hook</h2>
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={getBool(doc.style, ["hook", "enabled"], true)}
          disabled={locked}
          onChange={(e) =>
            dispatch({ type: "setStyle", path: ["hook", "enabled"], value: e.target.checked })
          }
        />
        <span>Tampilkan hook</span>
      </label>
      <label className="editor-field">
        <span>Ukuran hook</span>
        <input
          type="number"
          min={20}
          max={160}
          value={hookSizeDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setHookSizeDraft(raw);
            if (raw.trim() === "") return;
            const num = Number(raw);
            if (Number.isFinite(num) && num >= 20) {
              previewDebounced(["hook", "size"], Math.min(160, Math.round(num)));
            }
          }}
          onBlur={() => {
            const num = Number(hookSizeDraft);
            if (hookSizeDraft.trim() === "" || !Number.isFinite(num)) {
              setHookSizeDraft(String(hookSize));
              flushCommit();
              return;
            }
            const clamped = Math.max(20, Math.min(160, Math.round(num)));
            setHookSizeDraft(String(clamped));
            if (clamped !== hookSize) previewDebounced(["hook", "size"], clamped);
            flushCommit();
          }}
        />
      </label>
      <label className="editor-field">
        <span>Warna hook</span>
        <input
          type="color"
          value={getStr(doc.style, ["hook", "color"], "#FFFFFF")}
          disabled={locked}
          onChange={(e) => previewDebounced(["hook", "color"], e.target.value)}
          onBlur={flushCommit}
        />
      </label>

      <h2 className="editor-lib-heading caps">Latar polos</h2>
      <label className="editor-field">
        <span>Warna latar polos</span>
        <input
          type="color"
          value={getStr(doc.style, ["background", "color"], "#1C1D14")}
          disabled={locked}
          onChange={(e) => previewDebounced(["background", "color"], e.target.value)}
          onBlur={flushCommit}
        />
      </label>

      <h2 className="editor-lib-heading caps">Templat gaya</h2>
      <div className="editor-lib-actions">
        <select
          aria-label="Pilih templat gaya"
          value={selectedTemplateId}
          disabled={locked}
          onChange={(e) => setSelectedTemplateId(e.target.value)}
        >
          <option value="">Pilih templat...</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="editor-btn"
          disabled={locked || !selectedTemplateId}
          onClick={handleApplyTemplate}
        >
          Pakai templat
        </button>
      </div>

      <div className="editor-lib-actions">
        <input
          type="text"
          placeholder="Nama templat baru"
          value={templateName}
          disabled={locked}
          onChange={(e) => setTemplateName(e.target.value)}
        />
        <button
          type="button"
          className="editor-btn"
          disabled={locked || !templateName.trim() || saveTemplateMutation.isPending}
          onClick={() => void handleSaveTemplate()}
        >
          Simpan sebagai templat
        </button>
      </div>

      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() => {
          void projectStyle;
          dispatch({ type: "replaceStyle", style: {} });
          pushNotice({ message: "Dikembalikan ke gaya project." });
        }}
      >
        Kembalikan ke gaya project
      </button>

      {templateErr ? (
        <p className="editor-field-error" role="alert">
          {templateErr}
        </p>
      ) : null}
    </div>
  );
}
