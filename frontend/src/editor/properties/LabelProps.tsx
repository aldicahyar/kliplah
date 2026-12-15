import { useEffect, useRef, useState } from "react";
import type { Overlay } from "../../lib/overlayEdit";
import { formatClock } from "../../lib/subtitleEdit";
import { IN_TYPE_OPTIONS, OUT_TYPE_OPTIONS } from "../animationOptions";
import type { EditAction } from "../doc";
import type { Selection } from "../selection";

export interface LabelPropsView {
  overlay: Overlay;
  duration: number;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  onSelect: (s: Selection) => void;
}

const DEBOUNCE_MS = 400;

export function LabelProps({
  overlay,
  locked,
  dispatch,
  preview,
  commit,
  onSelect,
}: LabelPropsView) {
  const size = typeof overlay.style?.size === "number" ? overlay.style.size : 56;
  const color = typeof overlay.style?.color === "string" ? overlay.style.color : "#FFFFFF";
  const box = overlay.style?.box ?? {};
  const boxEnabled = Boolean(box.enabled);
  const boxColor = typeof box.color === "string" ? box.color : "#000000";
  const boxOpacity = typeof box.opacity === "number" ? box.opacity : 0.6;

  const [sizeDraft, setSizeDraft] = useState(String(size));
  const [xDraft, setXDraft] = useState(String(Math.round(overlay.x * 100)));
  const [yDraft, setYDraft] = useState(String(Math.round(overlay.y * 100)));
  const [rotDraft, setRotDraft] = useState(String(Math.round(overlay.rotation)));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    setSizeDraft(String(size));
  }, [overlay.id, size]);

  useEffect(() => {
    setXDraft(String(Math.round(overlay.x * 100)));
    setYDraft(String(Math.round(overlay.y * 100)));
  }, [overlay.id, overlay.x, overlay.y]);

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

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Label teks</h2>

      <label className="editor-field">
        <span>Teks label</span>
        <input
          type="text"
          value={overlay.text ?? ""}
          disabled={locked}
          onChange={(e) => previewDebounced({ text: e.target.value })}
          onBlur={flushCommit}
        />
      </label>

      <label className="editor-field">
        <span>Ukuran teks</span>
        <input
          type="number"
          min={16}
          max={200}
          value={sizeDraft}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            setSizeDraft(raw);
            if (raw.trim() === "") return;
            const parsed = Number(raw);
            if (Number.isFinite(parsed) && parsed >= 16) {
              previewDebounced({ style: { ...overlay.style, size: Math.min(200, parsed) } });
            }
          }}
          onBlur={() => {
            const parsed = Number(sizeDraft);
            if (sizeDraft.trim() === "" || !Number.isFinite(parsed)) {
              setSizeDraft(String(size));
              flushCommit();
              return;
            }
            const clamped = Math.max(16, Math.min(200, Math.round(parsed)));
            setSizeDraft(String(clamped));
            if (clamped !== size) {
              previewDebounced({ style: { ...overlay.style, size: clamped } });
            }
            flushCommit();
          }}
        />
      </label>

      <label className="editor-field">
        <span>Warna teks</span>
        <input
          type="color"
          value={color}
          disabled={locked}
          onChange={(e) =>
            previewDebounced({ style: { ...overlay.style, color: e.target.value } })
          }
          onBlur={flushCommit}
        />
      </label>

      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={boxEnabled}
          disabled={locked}
          onChange={(e) =>
            dispatch({
              type: "updateOverlay",
              id: overlay.id,
              patch: {
                style: {
                  ...overlay.style,
                  box: { ...box, enabled: e.target.checked },
                },
              },
            })
          }
        />
        <span>Kotak latar</span>
      </label>

      {boxEnabled ? (
        <>
          <label className="editor-field">
            <span>Warna kotak</span>
            <input
              type="color"
              value={boxColor}
              disabled={locked}
              onChange={(e) =>
                previewDebounced({
                  style: { ...overlay.style, box: { ...box, color: e.target.value } },
                })
              }
              onBlur={flushCommit}
            />
          </label>
          <label className="editor-field">
            <span>Kepekatan kotak</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={boxOpacity}
              disabled={locked}
              onChange={(e) =>
                previewDebounced({
                  style: {
                    ...overlay.style,
                    box: { ...box, opacity: Number(e.target.value) },
                  },
                })
              }
              onPointerUp={flushCommit}
            />
          </label>
        </>
      ) : null}

      <div className="editor-props-row-2">
        <label className="editor-field">
          <span>Posisi X (%)</span>
          <input
            type="number"
            min={0}
            max={100}
            value={xDraft}
            disabled={locked}
            onChange={(e) => {
              const raw = e.target.value;
              setXDraft(raw);
              if (raw.trim() === "") return;
              const num = Number(raw);
              if (Number.isFinite(num)) {
                previewDebounced({ x: num / 100 });
              }
            }}
            onBlur={() => {
              if (xDraft.trim() === "") {
                setXDraft(String(Math.round(overlay.x * 100)));
                return;
              }
              flushCommit();
            }}
          />
        </label>

        <label className="editor-field">
          <span>Posisi Y (%)</span>
          <input
            type="number"
            min={0}
            max={100}
            value={yDraft}
            disabled={locked}
            onChange={(e) => {
              const raw = e.target.value;
              setYDraft(raw);
              if (raw.trim() === "") return;
              const num = Number(raw);
              if (Number.isFinite(num)) {
                previewDebounced({ y: num / 100 });
              }
            }}
            onBlur={() => {
              if (yDraft.trim() === "") {
                setYDraft(String(Math.round(overlay.y * 100)));
                return;
              }
              flushCommit();
            }}
          />
        </label>
      </div>

      <label className="editor-field">
        <span>Rotasi (derajat)</span>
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
            const num = Number(raw);
            if (Number.isFinite(num)) {
              previewDebounced({ rotation: Math.max(-180, Math.min(180, num)) });
            }
          }}
          onBlur={() => {
            const num = Number(rotDraft);
            if (rotDraft.trim() === "" || rotDraft === "-" || !Number.isFinite(num)) {
              setRotDraft(String(Math.round(overlay.rotation)));
              flushCommit();
              return;
            }
            const clamped = Math.max(-180, Math.min(180, Math.round(num)));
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

      {(() => {
        const lblAnim =
          (overlay.style?.animation as { in?: string; out?: string } | undefined) ?? {};
        const inVal = typeof lblAnim.in === "string" ? lblAnim.in : "none";
        const outVal = typeof lblAnim.out === "string" ? lblAnim.out : "none";
        return (
          <>
            <label className="editor-field">
              <span>Animasi masuk label</span>
              <select
                value={inVal}
                disabled={locked}
                onChange={(e) =>
                  dispatch({
                    type: "updateOverlay",
                    id: overlay.id,
                    patch: {
                      style: {
                        ...(overlay.style ?? {}),
                        animation: { in: e.target.value, out: outVal },
                      },
                    },
                  })
                }
              >
                {IN_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="editor-field">
              <span>Animasi keluar label</span>
              <select
                value={outVal}
                disabled={locked}
                onChange={(e) =>
                  dispatch({
                    type: "updateOverlay",
                    id: overlay.id,
                    patch: {
                      style: {
                        ...(overlay.style ?? {}),
                        animation: { in: inVal, out: e.target.value },
                      },
                    },
                  })
                }
              >
                {OUT_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        );
      })()}

      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() => {
          dispatch({ type: "removeOverlay", id: overlay.id });
          onSelect(null);
        }}
      >
        Hapus label
      </button>
    </div>
  );
}
