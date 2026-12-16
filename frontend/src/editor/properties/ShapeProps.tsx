import { useEffect, useRef, useState } from "react";
import type { Overlay, ShapeStyle } from "../../lib/overlayEdit";
import { formatClock } from "../../lib/subtitleEdit";
import { NEW_IN_TYPE_OPTIONS, OUT_TYPE_OPTIONS } from "../animationOptions";
import type { EditAction } from "../doc";
import type { Selection } from "../selection";
import { HOLLOW_KINDS, SHAPE_LABELS, type ShapeKind } from "../shapes";
import { GestureSliderInput } from "./SliderField";

export interface ShapePropsView {
  overlay: Overlay;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  onSelect: (s: Selection) => void;
}

const DEBOUNCE_MS = 400;

export function ShapeProps({
  overlay,
  locked,
  dispatch,
  preview,
  commit,
  onSelect,
}: ShapePropsView) {
  const s = (overlay.style ?? {}) as Partial<ShapeStyle>;
  const shape = (s.shape ?? "rect") as ShapeKind;
  const isLine = shape === "line";
  const canHollow = HOLLOW_KINDS.includes(shape as "rect" | "ellipse");
  const hollow = canHollow && s.fill === null;
  const fillColor = typeof s.fill === "string" ? s.fill : "#FFD400";
  const outlineColor = typeof s.outline_color === "string" ? s.outline_color : "#FFFFFF";
  const outlineWidth = typeof s.outline_width === "number" ? s.outline_width : 6;
  const w = typeof s.w === "number" ? s.w : 260;
  const h = typeof s.h === "number" ? s.h : isLine ? 8 : 160;
  const opacity = typeof s.opacity === "number" ? s.opacity : 1;

  const [wDraft, setWDraft] = useState(String(w));
  const [hDraft, setHDraft] = useState(String(h));
  const [tebalDraft, setTebalDraft] = useState(String(outlineWidth));
  const [rotDraft, setRotDraft] = useState(String(Math.round(overlay.rotation)));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    setWDraft(String(w));
    setHDraft(String(h));
  }, [overlay.id, w, h]);

  useEffect(() => {
    setTebalDraft(String(outlineWidth));
  }, [overlay.id, outlineWidth]);

  useEffect(() => {
    setRotDraft(String(Math.round(overlay.rotation)));
  }, [overlay.id, overlay.rotation]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        commitRef.current();
      }
    };
  }, []);

  const previewDebounced = (patch: Partial<Overlay>) => {
    if (locked) return;
    preview({ type: "updateOverlay", id: overlay.id, patch });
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

  const patchStyle = (extra: Partial<ShapeStyle>, immediate = false) => {
    const nextStyle = { ...overlay.style, ...extra };
    if (immediate) {
      dispatch({ type: "updateOverlay", id: overlay.id, patch: { style: nextStyle } });
    } else {
      previewDebounced({ style: nextStyle });
    }
  };

  const minOutline = hollow ? 2 : 0;
  const anim = s.animation ?? { in: "none", out: "none" };
  const inVal = typeof anim.in === "string" ? anim.in : "none";
  const outVal = typeof anim.out === "string" ? anim.out : "none";

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">{SHAPE_LABELS[shape] ?? shape}</h2>

      {canHollow ? (
        <label className="editor-check-row">
          <input
            type="checkbox"
            checked={hollow}
            disabled={locked}
            onChange={(e) => {
              const nextHollow = e.target.checked;
              patchStyle(
                {
                  fill: nextHollow ? null : fillColor,
                  outline_width: nextHollow ? Math.max(2, outlineWidth) : outlineWidth,
                },
                true,
              );
            }}
          />
          <span>Tanpa isi</span>
        </label>
      ) : null}

      {!hollow ? (
        <label className="editor-field">
          <span>Isi</span>
          <input
            type="color"
            value={fillColor}
            disabled={locked}
            onChange={(e) => patchStyle({ fill: e.target.value })}
            onBlur={flushCommit}
          />
        </label>
      ) : null}

      <label className="editor-field">
        <span>Tepi</span>
        <input
          type="color"
          value={outlineColor}
          disabled={locked}
          onChange={(e) => patchStyle({ outline_color: e.target.value })}
          onBlur={flushCommit}
        />
      </label>

      <label className="editor-field">
        <span>Tebal</span>
        <input
          type="number"
          min={minOutline}
          max={40}
          value={tebalDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setTebalDraft(raw);
            if (raw.trim() === "") return;
            const n = Number(raw);
            if (Number.isFinite(n) && n >= minOutline) {
              patchStyle({ outline_width: Math.min(40, Math.round(n)) });
            }
          }}
          onBlur={() => {
            const n = Number(tebalDraft);
            const clamped =
              tebalDraft.trim() === "" || !Number.isFinite(n)
                ? outlineWidth
                : Math.max(minOutline, Math.min(40, Math.round(n)));
            setTebalDraft(String(clamped));
            if (clamped !== outlineWidth) patchStyle({ outline_width: clamped });
            flushCommit();
          }}
        />
      </label>

      <div className="editor-props-row-2">
        <label className="editor-field">
          <span>{isLine ? "Panjang" : "Lebar"}</span>
          <input
            type="number"
            min={8}
            max={1920}
            value={wDraft}
            disabled={locked}
            onChange={(e) => {
              const raw = e.target.value;
              setWDraft(raw);
              if (raw.trim() === "") return;
              const n = Number(raw);
              if (Number.isFinite(n) && n >= 8) {
                patchStyle({ w: Math.min(1920, Math.round(n)) });
              }
            }}
            onBlur={() => {
              const n = Number(wDraft);
              const clamped =
                wDraft.trim() === "" || !Number.isFinite(n)
                  ? w
                  : Math.max(8, Math.min(1920, Math.round(n)));
              setWDraft(String(clamped));
              if (clamped !== w) patchStyle({ w: clamped });
              flushCommit();
            }}
          />
        </label>

        <label className="editor-field">
          <span>{isLine ? "Tebal garis" : "Tinggi"}</span>
          <input
            type="number"
            min={isLine ? 2 : 8}
            max={isLine ? 80 : 1920}
            value={hDraft}
            disabled={locked}
            onChange={(e) => {
              const raw = e.target.value;
              setHDraft(raw);
              if (raw.trim() === "") return;
              const n = Number(raw);
              const lo = isLine ? 2 : 8;
              const hi = isLine ? 80 : 1920;
              if (Number.isFinite(n) && n >= lo) {
                patchStyle({ h: Math.min(hi, Math.round(n)) });
              }
            }}
            onBlur={() => {
              const n = Number(hDraft);
              const lo = isLine ? 2 : 8;
              const hi = isLine ? 80 : 1920;
              const clamped =
                hDraft.trim() === "" || !Number.isFinite(n)
                  ? h
                  : Math.max(lo, Math.min(hi, Math.round(n)));
              setHDraft(String(clamped));
              if (clamped !== h) patchStyle({ h: clamped });
              flushCommit();
            }}
          />
        </label>
      </div>

      <label className="editor-field">
        <span>{`Transparansi (${Math.round(opacity * 100)}%)`}</span>
        <GestureSliderInput
          aria-label="Transparansi"
          min={0}
          max={100}
          step={5}
          value={Math.round(opacity * 100)}
          disabled={locked}
          onPreviewValue={(v) => {
            if (locked) return;
            preview({ type: "updateOverlay", id: overlay.id, patch: { style: { ...overlay.style, opacity: v / 100 } } });
          }}
          onCommit={() => commit()}
        />
      </label>

      <label className="editor-field">
        <span>Putaran</span>
        <input
          type="number"
          min={-180}
          max={180}
          value={rotDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setRotDraft(raw);
            if (raw.trim() === "" || raw === "-") return;
            const n = Number(raw);
            if (Number.isFinite(n)) {
              previewDebounced({ rotation: Math.max(-180, Math.min(180, n)) });
            }
          }}
          onBlur={() => {
            const n = Number(rotDraft);
            const clamped =
              rotDraft.trim() === "" || rotDraft === "-" || !Number.isFinite(n)
                ? Math.round(overlay.rotation)
                : Math.max(-180, Math.min(180, Math.round(n)));
            setRotDraft(String(clamped));
            if (clamped !== Math.round(overlay.rotation)) {
              previewDebounced({ rotation: clamped });
            }
            flushCommit();
          }}
        />
      </label>

      <div className="editor-props-time-row">
        <span>{`Awal: ${formatClock(overlay.start)}`}</span>
        <div className="editor-props-nudges">
          <button
            type="button"
            className="editor-btn"
            aria-label="Kurangi awal 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "updateOverlay",
                id: overlay.id,
                patch: { start: Math.round((overlay.start - 0.1) * 1000) / 1000 },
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
                type: "updateOverlay",
                id: overlay.id,
                patch: { start: Math.round((overlay.start + 0.1) * 1000) / 1000 },
              })
            }
          >
            +
          </button>
        </div>
      </div>

      <div className="editor-props-time-row">
        <span>{`Akhir: ${formatClock(overlay.end)}`}</span>
        <div className="editor-props-nudges">
          <button
            type="button"
            className="editor-btn"
            aria-label="Kurangi akhir 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "updateOverlay",
                id: overlay.id,
                patch: { end: Math.round((overlay.end - 0.1) * 1000) / 1000 },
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
                type: "updateOverlay",
                id: overlay.id,
                patch: { end: Math.round((overlay.end + 0.1) * 1000) / 1000 },
              })
            }
          >
            +
          </button>
        </div>
      </div>

      <label className="editor-field">
        <span>Masuk</span>
        <select
          value={inVal}
          disabled={locked}
          onChange={(e) => patchStyle({ animation: { in: e.target.value, out: outVal } }, true)}
        >
          {NEW_IN_TYPE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <label className="editor-field">
        <span>Keluar</span>
        <select
          value={outVal}
          disabled={locked}
          onChange={(e) => patchStyle({ animation: { in: inVal, out: e.target.value } }, true)}
        >
          {OUT_TYPE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() => {
          dispatch({ type: "removeOverlay", id: overlay.id });
          onSelect(null);
        }}
      >
        Hapus
      </button>
    </div>
  );
}
