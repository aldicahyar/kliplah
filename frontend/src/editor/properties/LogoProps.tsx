import { useEffect, useRef, useState } from "react";
import type { EditAction, EditDoc } from "../doc";
import { LOGO_ANCHOR_OPTIONS } from "../logoAnchors";

export interface LogoPropsView {
  doc: EditDoc;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
}

const DEBOUNCE_MS = 400;

export function LogoProps({
  doc,
  locked,
  dispatch,
  preview,
  commit,
}: LogoPropsView) {
  const rawLogo = doc.style.logo as Record<string, unknown> | null | undefined;
  const anchor = rawLogo && typeof rawLogo.anchor === "string" ? rawLogo.anchor : "top-right";
  const size = rawLogo && typeof rawLogo.size === "number" ? rawLogo.size : 160;
  const opacity = rawLogo && typeof rawLogo.opacity === "number" ? rawLogo.opacity : 0.9;

  const [sizeDraft, setSizeDraft] = useState(String(size));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    setSizeDraft(String(size));
  }, [size]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        commitRef.current();
      }
    };
  }, []);

  if (!rawLogo || typeof rawLogo !== "object") {
    return (
      <div className="editor-props-body">
        <p className="key-footnote">Belum ada logo terpasang.</p>
      </div>
    );
  }

  const previewLogo = (patch: Record<string, unknown>) => {
    if (locked) return;
    preview({ type: "setLogo", logo: { ...rawLogo, ...patch } });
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

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Logo</h2>

      <label className="editor-field">
        <span>Posisi sudut</span>
        <select
          value={anchor}
          disabled={locked}
          onChange={(e) =>
            dispatch({ type: "setLogo", logo: { ...rawLogo, anchor: e.target.value } })
          }
        >
          {LOGO_ANCHOR_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <label className="editor-field">
        <span>Ukuran logo (px)</span>
        <input
          type="number"
          min={24}
          max={600}
          value={sizeDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setSizeDraft(raw);
            if (raw.trim() === "") return;
            const num = Number(raw);
            if (Number.isFinite(num) && num >= 24) {
              previewLogo({ size: Math.min(600, Math.round(num)) });
            }
          }}
          onBlur={() => {
            const num = Number(sizeDraft);
            if (sizeDraft.trim() === "" || !Number.isFinite(num)) {
              setSizeDraft(String(size));
              flushCommit();
              return;
            }
            const clamped = Math.max(24, Math.min(600, Math.round(num)));
            setSizeDraft(String(clamped));
            if (clamped !== size) previewLogo({ size: clamped });
            flushCommit();
          }}
        />
      </label>

      <label className="editor-field">
        <span>Kepekatan logo</span>
        <input
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={opacity}
          disabled={locked}
          onChange={(e) => previewLogo({ opacity: Number(e.target.value) })}
          onPointerUp={flushCommit}
        />
      </label>
    </div>
  );
}
