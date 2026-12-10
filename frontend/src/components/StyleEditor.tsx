import { useEffect, useMemo, useRef, useState } from "react";
import { useSaveClipAsTemplate, type ClipPatch, type ClipWithStyleOut, type SubtitleLine } from "../api/clips";
import { ApiError } from "../api/client";
import { useFonts, useStyleTemplates } from "../api/system";
import { EditorialDropdown } from "./EditorialDropdown";
import { StatusNotice } from "./StatusNotice";

export type EffectiveStyle = Record<string, unknown>;

export interface StyleEditorProps {
  clip: ClipWithStyleOut;
  locked: boolean;
  enqueue: (
    build: (latest: ClipWithStyleOut) => ClipPatch | null,
    opts?: { kind?: "trim" | "other" },
  ) => Promise<ClipWithStyleOut | null>;
  onDraftStyle?: (style: EffectiveStyle | null) => void;
  /** Lets the page send style changes still waiting for the debounce (before Render). */
  registerFlush?: (flush: (() => void) | null) => void;
}

interface PendingChange {
  path: string[];
  value: unknown;
}

const DEBOUNCE_MS = 400;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function countOverrideLeaves(obj: unknown): number {
  if (!isPlainObject(obj)) return obj === undefined ? 0 : 1;
  let total = 0;
  for (const val of Object.values(obj)) {
    if (isPlainObject(val)) {
      total += countOverrideLeaves(val);
    } else if (val !== undefined) {
      total += 1;
    }
  }
  return total;
}

function setPath(root: EffectiveStyle, path: string[], value: unknown): EffectiveStyle {
  if (path.length === 0) return root;
  const [head, ...rest] = path;
  if (rest.length === 0) {
    return { ...root, [head]: value };
  }
  const child = isPlainObject(root[head]) ? (root[head] as EffectiveStyle) : {};
  return { ...root, [head]: setPath(child, rest, value) };
}

function strAt(obj: EffectiveStyle, path: string[], fallback: string): string {
  let cur: unknown = obj;
  for (const key of path) {
    if (!isPlainObject(cur)) return fallback;
    cur = cur[key];
  }
  return typeof cur === "string" ? cur : fallback;
}

function numAt(obj: EffectiveStyle, path: string[], fallback: number): number {
  let cur: unknown = obj;
  for (const key of path) {
    if (!isPlainObject(cur)) return fallback;
    cur = cur[key];
  }
  return typeof cur === "number" && Number.isFinite(cur) ? cur : fallback;
}

function boolAt(obj: EffectiveStyle, path: string[], fallback: boolean): boolean {
  let cur: unknown = obj;
  for (const key of path) {
    if (!isPlainObject(cur)) return fallback;
    cur = cur[key];
  }
  return typeof cur === "boolean" ? cur : fallback;
}

export const ANCHOR_OPTIONS = [
  { value: "top", label: "Atas" },
  { value: "middle", label: "Tengah" },
  { value: "bottom", label: "Bawah" },
];

const MODE_OPTIONS = [
  { value: "line", label: "Per baris" },
  { value: "highlight_word", label: "Sorot kata" },
];

const LANG_MODE_OPTIONS = [
  { value: "target", label: "Terjemahan" },
  { value: "bilingual", label: "Dwibahasa" },
  { value: "original", label: "Bahasa asli" },
];

export function StyleEditor({ clip, locked, enqueue, onDraftStyle, registerFlush }: StyleEditorProps) {
  const fontsQuery = useFonts();
  const templatesQuery = useStyleTemplates();
  const saveTemplateMutation = useSaveClipAsTemplate();

  const serverStyle = useMemo(
    () => ((clip.effective_style ?? {}) as EffectiveStyle),
    [clip.effective_style],
  );

  // Unsaved and in-flight changes per path, laid over the server style. A save response only drops the paths it
  // saved (and only when the value is still the one sent), so typing in another field survives it; a failed save
  // drops its paths so the server value shows again (spec 5.5; V11a verification X, Penting 1-3).
  const [overlays, setOverlays] = useState<Record<string, PendingChange>>({});
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templateMsg, setTemplateMsg] = useState<string | null>(null);
  const [templateErr, setTemplateErr] = useState<string | null>(null);

  const unsentRef = useRef<Map<string, PendingChange>>(new Map());
  const timerRef = useRef<number | null>(null);
  const enqueueRef = useRef(enqueue);
  enqueueRef.current = enqueue;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const onDraftStyleRef = useRef(onDraftStyle);
  onDraftStyleRef.current = onDraftStyle;

  const draft = useMemo(
    () => Object.values(overlays).reduce((acc, o) => setPath(acc, o.path, o.value), serverStyle),
    [serverStyle, overlays],
  );
  const hasOverlays = Object.keys(overlays).length > 0;

  useEffect(() => {
    onDraftStyle?.(hasOverlays ? draft : null);
  }, [draft, hasOverlays, onDraftStyle]);

  const send = (entries: PendingChange[]) => {
    if (entries.length === 0) return Promise.resolve(null);
    return enqueueRef
      .current((latest) => {
        let base = (latest.effective_style ?? {}) as EffectiveStyle;
        for (const entry of entries) base = setPath(base, entry.path, entry.value);
        return { style_override: base };
      })
      .then((updated) => {
        setOverlays((prev) => {
          let next = prev;
          for (const entry of entries) {
            const key = entry.path.join(".");
            if (next[key] && next[key].value === entry.value) {
              if (next === prev) next = { ...prev };
              delete next[key];
            }
          }
          return next;
        });
        return updated;
      });
  };

  const flushUnsent = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const entries = Array.from(unsentRef.current.values());
    unsentRef.current.clear();
    if (lockedRef.current) return;
    void send(entries);
  };
  const flushRef = useRef(flushUnsent);
  flushRef.current = flushUnsent;

  useEffect(() => {
    registerFlush?.(() => flushRef.current());
    return () => registerFlush?.(null);
  }, [registerFlush]);

  useEffect(() => {
    return () => {
      flushRef.current();
      onDraftStyleRef.current?.(null);
    };
  }, []);

  const templates = useMemo(() => templatesQuery.data ?? [], [templatesQuery.data]);
  useEffect(() => {
    if (!selectedTemplateId && templates.length > 0) {
      setSelectedTemplateId(templates[0].id);
    }
  }, [templates, selectedTemplateId]);

  const overrideCount = useMemo(() => countOverrideLeaves(clip.style_override), [clip.style_override]);
  const hasTranslated = useMemo(
    () => ((clip.subtitles ?? []) as unknown as SubtitleLine[]).some((l) => l.source === "translated"),
    [clip.subtitles],
  );

  const setOverlay = (path: string[], value: unknown) => {
    setOverlays((prev) => ({ ...prev, [path.join(".")]: { path, value } }));
  };

  const commitImmediate = (path: string[], value: unknown) => {
    if (locked) return;
    setOverlay(path, value);
    void send([{ path, value }]);
  };

  const scheduleDebounced = (path: string[], value: unknown) => {
    if (locked) return;
    setOverlay(path, value);
    unsentRef.current.set(path.join("."), { path, value });
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flushRef.current();
    }, DEBOUNCE_MS);
  };

  const dropUnsaved = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    unsentRef.current.clear();
    setOverlays({});
  };

  const handleReset = () => {
    if (locked || overrideCount === 0) return;
    dropUnsaved();
    void enqueue(() => ({ style_override: {} }));
  };

  const handleApplyTemplate = () => {
    if (locked || !selectedTemplateId) return;
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl) return;
    dropUnsaved();
    void enqueue(() => ({ style_override: tpl.style as EffectiveStyle }));
  };

  const handleSaveAsTemplate = async () => {
    if (locked) return;
    setTemplateMsg(null);
    setTemplateErr(null);
    // The template is built from the saved clip style: send pending changes and wait for the queue first.
    flushUnsent();
    await enqueue(() => null);
    try {
      const saved = await saveTemplateMutation.mutateAsync({
        clipId: clip.id,
        name: templateName.trim(),
      });
      setTemplateMsg(`Templat "${saved.name}" tersimpan. Bisa dipilih saat membuat project baru.`);
      setTemplateName("");
    } catch (err) {
      setTemplateErr(err instanceof ApiError ? err.message : "Gagal menyimpan templat.");
    }
  };

  const fontOptions = useMemo(() => {
    const list = fontsQuery.data ?? [];
    if (list.length > 0) {
      return list.map((f) => ({ value: f.family, label: f.family }));
    }
    const current = strAt(draft, ["font_family"], "Montserrat ExtraBold");
    return [{ value: current, label: current }];
  }, [fontsQuery.data, draft]);

  const subMode = strAt(draft, ["subtitle", "mode"], "line");
  const hookObj = isPlainObject(draft.hook) ? draft.hook : {};
  const hookDurationFull = hookObj.duration === "full";
  const hookDurationSec = typeof hookObj.duration === "number" ? hookObj.duration : 3;

  return (
    <div className="style-editor">
      <div className="style-status-bar">
        <p className="key-footnote">
          {overrideCount === 0
            ? "Klip ini memakai gaya project."
            : `Klip ini punya gaya sendiri (${overrideCount} pengaturan berbeda dari project).`}
        </p>
        <button
          type="button"
          className="btn-outline"
          disabled={locked || overrideCount === 0}
          onClick={handleReset}
        >
          Kembalikan ke gaya project
        </button>
      </div>

      <section className="style-group">
        <h3 className="caps style-group-title">HURUF</h3>
        <div className="style-field">
          <label className="style-label" htmlFor="style-font-family">
            Jenis huruf
          </label>
          <EditorialDropdown
            id="style-font-family"
            ariaLabel="Huruf"
            value={strAt(draft, ["font_family"], "Montserrat ExtraBold")}
            options={fontOptions}
            disabled={locked}
            onChange={(val) => commitImmediate(["font_family"], val)}
          />
        </div>
      </section>

      <section className="style-group">
        <h3 className="caps style-group-title">SUBTITEL</h3>
        <div className="style-field-grid">
          <label className="style-check">
            <input
              type="checkbox"
              aria-label="Tampilkan subtitel"
              checked={boolAt(draft, ["subtitle", "enabled"], true)}
              disabled={locked}
              onChange={(e) => commitImmediate(["subtitle", "enabled"], e.target.checked)}
            />
            <span>Tampilkan subtitel</span>
          </label>

          <label className="style-check">
            <input
              type="checkbox"
              aria-label="Huruf kapital"
              checked={boolAt(draft, ["subtitle", "uppercase"], false)}
              disabled={locked}
              onChange={(e) => commitImmediate(["subtitle", "uppercase"], e.target.checked)}
            />
            <span>Huruf kapital</span>
          </label>

          <div className="style-field">
            <span className="style-label">Mode subtitel</span>
            <EditorialDropdown
              ariaLabel="Mode subtitel"
              value={subMode}
              options={MODE_OPTIONS}
              disabled={locked}
              onChange={(val) => commitImmediate(["subtitle", "mode"], val)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-sub-size">
              Ukuran subtitel
            </label>
            <input
              id="style-sub-size"
              type="number"
              className="field-input"
              aria-label="Ukuran subtitel"
              value={numAt(draft, ["subtitle", "size"], 104)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["subtitle", "size"], Number(e.target.value))}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-sub-color">
              Warna teks subtitel
            </label>
            <input
              id="style-sub-color"
              type="color"
              className="field-input style-color-input"
              aria-label="Warna teks subtitel"
              value={strAt(draft, ["subtitle", "color"], "#FFFFFF")}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["subtitle", "color"], e.target.value)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-sub-outline-color">
              Warna garis tepi subtitel
            </label>
            <input
              id="style-sub-outline-color"
              type="color"
              className="field-input style-color-input"
              aria-label="Warna garis tepi subtitel"
              value={strAt(draft, ["subtitle", "outline_color"], "#000000")}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["subtitle", "outline_color"], e.target.value)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-sub-outline-width">
              Tebal garis tepi subtitel
            </label>
            <input
              id="style-sub-outline-width"
              type="number"
              className="field-input"
              aria-label="Tebal garis tepi subtitel"
              value={numAt(draft, ["subtitle", "outline_width"], 8)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["subtitle", "outline_width"], Number(e.target.value))}
            />
          </div>

          {subMode === "highlight_word" ? (
            <div className="style-field">
              <label className="style-label" htmlFor="style-sub-highlight">
                Warna sorotan
              </label>
              <input
                id="style-sub-highlight"
                type="color"
                className="field-input style-color-input"
                aria-label="Warna sorotan"
                value={strAt(draft, ["subtitle", "highlight_color"], "#FFE14D")}
                disabled={locked}
                onChange={(e) => scheduleDebounced(["subtitle", "highlight_color"], e.target.value)}
              />
            </div>
          ) : null}

          <div className="style-field">
            <span className="style-label">Posisi subtitel</span>
            <EditorialDropdown
              ariaLabel="Posisi subtitel"
              value={strAt(draft, ["subtitle", "position", "anchor"], "bottom")}
              options={ANCHOR_OPTIONS}
              disabled={locked}
              onChange={(val) => commitImmediate(["subtitle", "position", "anchor"], val)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-sub-offset">
              Jarak dari tepi (px 1080x1920)
            </label>
            <input
              id="style-sub-offset"
              type="number"
              className="field-input"
              aria-label="Jarak tepi subtitel"
              value={numAt(draft, ["subtitle", "position", "offset_y"], 420)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["subtitle", "position", "offset_y"], Number(e.target.value))}
            />
          </div>

          <label className="style-check">
            <input
              type="checkbox"
              aria-label="Kotak latar subtitel"
              checked={boolAt(draft, ["subtitle", "box", "enabled"], false)}
              disabled={locked}
              onChange={(e) => commitImmediate(["subtitle", "box", "enabled"], e.target.checked)}
            />
            <span>Kotak latar subtitel</span>
          </label>

          <div className="style-field">
            <label className="style-label" htmlFor="style-sub-box-color">
              Warna kotak subtitel
            </label>
            <input
              id="style-sub-box-color"
              type="color"
              className="field-input style-color-input"
              aria-label="Warna kotak subtitel"
              value={strAt(draft, ["subtitle", "box", "color"], "#000000")}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["subtitle", "box", "color"], e.target.value)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-sub-box-opacity">
              Kepekatan kotak subtitel
            </label>
            <input
              id="style-sub-box-opacity"
              type="number"
              step="0.05"
              min="0"
              max="1"
              className="field-input"
              aria-label="Kepekatan kotak subtitel"
              value={numAt(draft, ["subtitle", "box", "opacity"], 0.65)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["subtitle", "box", "opacity"], Number(e.target.value))}
            />
          </div>

          {hasTranslated ? (
            <div className="style-field">
              <span className="style-label">Mode bahasa</span>
              <EditorialDropdown
                ariaLabel="Mode bahasa"
                value={strAt(draft, ["subtitle", "language_mode"], "target")}
                options={LANG_MODE_OPTIONS}
                disabled={locked}
                onChange={(val) => commitImmediate(["subtitle", "language_mode"], val)}
              />
            </div>
          ) : null}
        </div>
      </section>

      <section className="style-group">
        <h3 className="caps style-group-title">HOOK</h3>
        <div className="style-field-grid">
          <label className="style-check">
            <input
              type="checkbox"
              aria-label="Tampilkan hook"
              checked={boolAt(draft, ["hook", "enabled"], true)}
              disabled={locked}
              onChange={(e) => commitImmediate(["hook", "enabled"], e.target.checked)}
            />
            <span>Tampilkan hook</span>
          </label>

          <label className="style-check">
            <input
              type="checkbox"
              aria-label="Sepanjang klip"
              checked={hookDurationFull}
              disabled={locked}
              onChange={(e) => commitImmediate(["hook", "duration"], e.target.checked ? "full" : 3)}
            />
            <span>Sepanjang klip</span>
          </label>

          {!hookDurationFull ? (
            <div className="style-field">
              <label className="style-label" htmlFor="style-hook-duration">
                Durasi hook (detik)
              </label>
              <input
                id="style-hook-duration"
                type="number"
                className="field-input"
                aria-label="Durasi hook"
                value={hookDurationSec}
                disabled={locked}
                onChange={(e) => scheduleDebounced(["hook", "duration"], Number(e.target.value))}
              />
            </div>
          ) : null}

          <div className="style-field">
            <label className="style-label" htmlFor="style-hook-size">
              Ukuran hook
            </label>
            <input
              id="style-hook-size"
              type="number"
              className="field-input"
              aria-label="Ukuran hook"
              value={numAt(draft, ["hook", "size"], 84)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["hook", "size"], Number(e.target.value))}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-hook-color">
              Warna teks hook
            </label>
            <input
              id="style-hook-color"
              type="color"
              className="field-input style-color-input"
              aria-label="Warna teks hook"
              value={strAt(draft, ["hook", "color"], "#FFFFFF")}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["hook", "color"], e.target.value)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-hook-outline-color">
              Warna garis tepi hook
            </label>
            <input
              id="style-hook-outline-color"
              type="color"
              className="field-input style-color-input"
              aria-label="Warna garis tepi hook"
              value={strAt(draft, ["hook", "outline_color"], "#000000")}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["hook", "outline_color"], e.target.value)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-hook-outline-width">
              Tebal garis tepi hook
            </label>
            <input
              id="style-hook-outline-width"
              type="number"
              className="field-input"
              aria-label="Tebal garis tepi hook"
              value={numAt(draft, ["hook", "outline_width"], 7)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["hook", "outline_width"], Number(e.target.value))}
            />
          </div>

          <div className="style-field">
            <span className="style-label">Posisi hook</span>
            <EditorialDropdown
              ariaLabel="Posisi hook"
              value={strAt(draft, ["hook", "position", "anchor"], "top")}
              options={ANCHOR_OPTIONS}
              disabled={locked}
              onChange={(val) => commitImmediate(["hook", "position", "anchor"], val)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-hook-offset">
              Jarak dari tepi (px 1080x1920)
            </label>
            <input
              id="style-hook-offset"
              type="number"
              className="field-input"
              aria-label="Jarak tepi hook"
              value={numAt(draft, ["hook", "position", "offset_y"], 260)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["hook", "position", "offset_y"], Number(e.target.value))}
            />
          </div>

          <label className="style-check">
            <input
              type="checkbox"
              aria-label="Kotak latar hook"
              checked={boolAt(draft, ["hook", "box", "enabled"], false)}
              disabled={locked}
              onChange={(e) => commitImmediate(["hook", "box", "enabled"], e.target.checked)}
            />
            <span>Kotak latar hook</span>
          </label>

          <div className="style-field">
            <label className="style-label" htmlFor="style-hook-box-color">
              Warna kotak hook
            </label>
            <input
              id="style-hook-box-color"
              type="color"
              className="field-input style-color-input"
              aria-label="Warna kotak hook"
              value={strAt(draft, ["hook", "box", "color"], "#000000")}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["hook", "box", "color"], e.target.value)}
            />
          </div>

          <div className="style-field">
            <label className="style-label" htmlFor="style-hook-box-opacity">
              Kepekatan kotak hook
            </label>
            <input
              id="style-hook-box-opacity"
              type="number"
              step="0.05"
              min="0"
              max="1"
              className="field-input"
              aria-label="Kepekatan kotak hook"
              value={numAt(draft, ["hook", "box", "opacity"], 0.65)}
              disabled={locked}
              onChange={(e) => scheduleDebounced(["hook", "box", "opacity"], Number(e.target.value))}
            />
          </div>
        </div>
      </section>

      <section className="style-group">
        <h3 className="caps style-group-title">LATAR</h3>
        <div className="style-field">
          <label className="style-label" htmlFor="style-bg-color">
            Warna latar polos
          </label>
          <input
            id="style-bg-color"
            type="color"
            className="field-input style-color-input"
            aria-label="Warna latar polos"
            value={strAt(draft, ["background", "color"], "#000000")}
            disabled={locked}
            onChange={(e) => scheduleDebounced(["background", "color"], e.target.value)}
          />
        </div>
      </section>

      <section className="style-group">
        <h3 className="caps style-group-title">PAKAI TEMPLAT</h3>
        <div className="style-template-row">
          <EditorialDropdown
            ariaLabel="Pilih templat"
            value={selectedTemplateId}
            options={templates.map((t) => ({ value: t.id, label: t.name }))}
            placeholder="Belum ada templat"
            disabled={locked || templates.length === 0}
            onChange={setSelectedTemplateId}
          />
          <button
            type="button"
            className="btn-outline"
            disabled={locked || !selectedTemplateId}
            onClick={handleApplyTemplate}
          >
            Terapkan ke klip ini
          </button>
        </div>
        <p className="key-footnote">Templat tanpa logo akan menghapus logo project dari klip ini.</p>
      </section>

      <section className="style-group">
        <h3 className="caps style-group-title">SIMPAN SEBAGAI TEMPLAT</h3>
        <div className="style-template-row">
          <input
            type="text"
            className="field-input"
            aria-label="Nama templat"
            placeholder="Nama templat baru..."
            value={templateName}
            disabled={locked}
            onChange={(e) => setTemplateName(e.target.value)}
          />
          <button
            type="button"
            className="btn-outline"
            disabled={locked || saveTemplateMutation.isPending}
            onClick={() => void handleSaveAsTemplate()}
          >
            Simpan sebagai templat
          </button>
        </div>
        {templateMsg ? <StatusNotice role="status" title="TEMPLAT TERSIMPAN" message={templateMsg} /> : null}
        {templateErr ? <StatusNotice role="alert" title="GAGAL MENYIMPAN TEMPLAT" message={templateErr} /> : null}
      </section>
    </div>
  );
}
