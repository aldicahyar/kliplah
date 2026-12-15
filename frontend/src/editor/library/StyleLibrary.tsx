import { useEffect, useRef, useState } from "react";
import { useSaveClipAsTemplate } from "../../api/clips";
import { ApiError } from "../../api/client";
import { useFonts, useStyleTemplates } from "../../api/system";
import {
  ACTIVE_TYPE_OPTIONS,
  CAPTION_MODE_OPTIONS,
  WORD_TYPE_OPTIONS,
  coerceCaptionAnimation,
} from "../animationOptions";
import type { EditAction, EditDoc } from "../doc";

export interface StyleLibraryProps {
  clipId: string;
  doc: EditDoc;
  locked: boolean;
  projectStyle: Record<string, unknown>;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

const DEBOUNCE_MS = 400;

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
  locked,
  projectStyle,
  dispatch,
  preview,
  commit,
}: StyleLibraryProps) {
  const fontsQuery = useFonts();
  const templatesQuery = useStyleTemplates();
  const saveTemplateMutation = useSaveClipAsTemplate();

  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templateMsg, setTemplateMsg] = useState<string | null>(null);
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

  const fonts = Array.isArray(fontsQuery.data) ? fontsQuery.data : [];
  const templates = Array.isArray(templatesQuery.data) ? templatesQuery.data : [];

  const handleApplyTemplate = () => {
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl || locked) return;
    dispatch({
      type: "replaceStyle",
      style: (tpl.style ?? {}) as Record<string, unknown>,
    });
    setTemplateMsg(`Templat "${tpl.name}" diterapkan.`);
    setTemplateErr(null);
  };

  const handleSaveTemplate = async () => {
    const name = templateName.trim();
    if (!name || locked) return;
    setTemplateErr(null);
    setTemplateMsg(null);
    try {
      await saveTemplateMutation.mutateAsync({ clipId, name });
      setTemplateName("");
      setTemplateMsg(`Disimpan sebagai templat "${name}".`);
    } catch (err) {
      setTemplateErr(err instanceof ApiError ? err.message : "Gagal menyimpan templat.");
    }
  };

  return (
    <div className="editor-lib-section">
      <h2 className="editor-lib-heading caps">Huruf</h2>
      <label className="editor-field">
        <span>Jenis huruf</span>
        <select
          value={getStr(doc.style, ["font", "family"], "Poppins")}
          disabled={locked}
          onChange={(e) =>
            dispatch({ type: "setStyle", path: ["font", "family"], value: e.target.value })
          }
        >
          {fonts.length > 0 ? (
            fonts.map((f) => (
              <option key={f.family} value={f.family}>
                {f.family}
              </option>
            ))
          ) : (
            <option value={getStr(doc.style, ["font", "family"], "Poppins")}>
              {getStr(doc.style, ["font", "family"], "Poppins")}
            </option>
          )}
        </select>
      </label>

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
      <label className="editor-field">
        <span>Mode subtitel</span>
        <select
          value={getStr(doc.style, ["subtitle", "mode"], "line")}
          disabled={locked}
          onChange={(e) =>
            dispatch({ type: "setStyle", path: ["subtitle", "mode"], value: e.target.value })
          }
        >
          <option value="line">Per baris</option>
          <option value="highlight_word">Sorot kata</option>
        </select>
      </label>
      {(() => {
        const subAnimMode = getStr(doc.style, ["subtitle", "animation", "mode"], "none") as
          | "none"
          | "word"
          | "active";
        const subAnimType = getStr(doc.style, ["subtitle", "animation", "type"], "pop");
        const typeOpts = subAnimMode === "active" ? ACTIVE_TYPE_OPTIONS : WORD_TYPE_OPTIONS;
        return (
          <>
            <label className="editor-field">
              <span>Animasi subtitel</span>
              <select
                value={subAnimMode}
                disabled={locked}
                onChange={(e) => {
                  const nextMode = e.target.value as "none" | "word" | "active";
                  dispatch({
                    type: "setStyle",
                    path: ["subtitle", "animation"],
                    value: coerceCaptionAnimation(nextMode, subAnimType),
                  });
                }}
              >
                {CAPTION_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            {subAnimMode !== "none" ? (
              <label className="editor-field">
                <span>Jenis animasi subtitel</span>
                <select
                  value={coerceCaptionAnimation(subAnimMode, subAnimType).type}
                  disabled={locked}
                  onChange={(e) =>
                    dispatch({
                      type: "setStyle",
                      path: ["subtitle", "animation"],
                      value: coerceCaptionAnimation(subAnimMode, e.target.value),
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
          setTemplateMsg("Dikembalikan ke gaya project.");
        }}
      >
        Kembalikan ke gaya project
      </button>

      {templateMsg ? <p className="key-footnote">{templateMsg}</p> : null}
      {templateErr ? (
        <p className="editor-field-error" role="alert">
          {templateErr}
        </p>
      ) : null}
    </div>
  );
}
