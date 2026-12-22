import { useEffect, useRef, useState } from "react";
import { readStickerStyle, type Overlay, type StickerStyle } from "../../lib/overlayEdit";
import { formatClock } from "../../lib/subtitleEdit";
import { NEW_IN_TYPE_OPTIONS, OUT_TYPE_OPTIONS } from "../animationOptions";
import type { EditAction } from "../doc";
import type { PlayheadStore } from "../playheadStore";
import type { Selection } from "../selection";
import { readStickerKeyframes } from "../stickerKeyframes";
import { GestureSliderInput } from "./SliderField";
import { StickerMotionProps } from "./StickerMotionProps";

export interface StickerPropsView {
  overlay: Overlay;
  playhead?: number;
  playheadStore?: PlayheadStore;
  onSeek?: (t: number) => void;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  onSelect: (s: Selection) => void;
}

const DEBOUNCE_MS = 400;

export function StickerProps({
  overlay,
  playhead,
  playheadStore,
  onSeek,
  locked,
  dispatch,
  preview,
  commit,
  onSelect,
}: StickerPropsView) {
  const s = readStickerStyle(overlay.style);
  const hasKfs = readStickerKeyframes(overlay).length > 0;
  const sizeLabel = hasKfs ? "Ukuran dasar" : "Ukuran";
  const opacityLabel = hasKfs ? "Transparansi dasar" : "Transparansi";
  const size = typeof s.size === "number" ? s.size : 160;
  const opacity = typeof s.opacity === "number" ? s.opacity : 1;
  const title = overlay.source?.kind === "asset" ? "Gambar" : "Stiker";
  const anim = s.animation ?? { in: "none", out: "none" };
  const inVal = typeof anim.in === "string" ? anim.in : "none";
  const outVal = typeof anim.out === "string" ? anim.out : "none";

  const [sizeDraft, setSizeDraft] = useState(String(size));
  const [rotDraft, setRotDraft] = useState(String(Math.round(overlay.rotation)));
  const [brokenAssetUrl, setBrokenAssetUrl] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const assetUrl =
    overlay.source?.kind === "asset"
      ? `/api/assets/${encodeURIComponent(overlay.source.asset_id)}/file`
      : null;

  useEffect(() => {
    if (brokenAssetUrl && brokenAssetUrl !== assetUrl) {
      setBrokenAssetUrl(null);
    }
  }, [brokenAssetUrl, assetUrl]);

  useEffect(() => {
    setSizeDraft(String(size));
  }, [overlay.id, size]);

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

  const patchStyle = (extra: Partial<StickerStyle>, immediate = false) => {
    const nextStyle = { ...overlay.style, ...extra };
    if (immediate) {
      dispatch({ type: "updateOverlay", id: overlay.id, patch: { style: nextStyle } });
    } else {
      previewDebounced({ style: nextStyle });
    }
  };

  const isAssetBroken = Boolean(assetUrl && brokenAssetUrl === assetUrl);

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">{title}</h2>

      {assetUrl ? (
        <>
          <img
            src={assetUrl}
            alt=""
            aria-hidden="true"
            style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
            onError={() => setBrokenAssetUrl(assetUrl)}
            onLoad={() => {
              if (brokenAssetUrl === assetUrl) setBrokenAssetUrl(null);
            }}
          />
          {isAssetBroken ? (
            <p className="editor-field-error" role="alert">
              Gambar tidak ditemukan
            </p>
          ) : null}
        </>
      ) : null}

      <div className="editor-field">
        <label htmlFor={`sticker-size-range-${overlay.id}`}>{sizeLabel}</label>
        <div className="editor-slider-with-num">
          <GestureSliderInput
            id={`sticker-size-range-${overlay.id}`}
            aria-label={sizeLabel}
            min={24}
            max={1080}
            step={1}
            value={Math.max(24, Math.min(1080, size))}
            disabled={locked}
            onPreviewValue={(v) => {
              if (locked) return;
              const clamped = Math.max(24, Math.min(1080, Math.round(v)));
              setSizeDraft(String(clamped));
              preview({
                type: "updateOverlay",
                id: overlay.id,
                patch: { style: { ...overlay.style, size: clamped } },
              });
            }}
            onCommit={() => commit()}
          />
          <input
            type="number"
            aria-label="Angka ukuran"
            min={24}
            max={1080}
            value={sizeDraft}
            disabled={locked}
            onChange={(e) => {
              const raw = e.target.value;
              setSizeDraft(raw);
              if (raw.trim() === "") return;
              const n = Number(raw);
              if (Number.isFinite(n) && n >= 24) {
                patchStyle({ size: Math.min(1080, Math.round(n)) });
              }
            }}
            onBlur={() => {
              const n = Number(sizeDraft);
              const clamped =
                sizeDraft.trim() === "" || !Number.isFinite(n)
                  ? size
                  : Math.max(24, Math.min(1080, Math.round(n)));
              setSizeDraft(String(clamped));
              if (clamped !== size) patchStyle({ size: clamped });
              flushCommit();
            }}
          />
        </div>
      </div>

      <label className="editor-field">
        <span>{`${opacityLabel} (${Math.round(opacity * 100)}%)`}</span>
        <GestureSliderInput
          aria-label={opacityLabel}
          min={0}
          max={100}
          step={5}
          value={Math.round(opacity * 100)}
          disabled={locked}
          onPreviewValue={(v) => {
            if (locked) return;
            preview({
              type: "updateOverlay",
              id: overlay.id,
              patch: { style: { ...overlay.style, opacity: v / 100 } },
            });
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

      <StickerMotionProps
        overlay={overlay}
        playhead={playhead}
        playheadStore={playheadStore}
        locked={locked}
        onSeek={onSeek}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
      />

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
