import { useEffect, useRef } from "react";
import type { Overlay } from "../../lib/overlayEdit";
import { formatClock } from "../../lib/subtitleEdit";
import type { EditAction } from "../doc";
import { usePlayhead, type PlayheadStore } from "../playheadStore";
import {
  KF_TABLE,
  KEYFRAME_EASE_LABELS,
  KEYFRAME_EASES,
  MAX_KEYFRAMES,
  PLAYHEAD_TOL_S,
  isKeyframeEase,
  keyframeAtPlayhead,
  keyframeState,
  readStickerKeyframes,
} from "../stickerKeyframes";
import { GestureSliderInput } from "./SliderField";

export interface StickerMotionPropsView {
  overlay: Overlay;
  playhead?: number;
  playheadStore?: PlayheadStore;
  locked: boolean;
  onSeek?: (t: number) => void;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
}

const BLOCK_EPS_S = 1e-4;

/**
 * Editorial "Gerak" section inside StickerProps for keyframe recording and interpolation.
 */
export function StickerMotionProps({
  overlay,
  playhead,
  playheadStore,
  locked,
  onSeek,
  dispatch,
  preview,
  commit,
}: StickerMotionPropsView) {
  const resolvedPlayhead = usePlayhead(playheadStore, playhead ?? overlay.start);
  const kfs = readStickerKeyframes(overlay);
  const hasKfs = kfs.length > 0;
  const insideBlock =
    resolvedPlayhead >= overlay.start - BLOCK_EPS_S &&
    resolvedPlayhead <= overlay.end + BLOCK_EPS_S;
  const activeIdx = insideBlock ? keyframeAtPlayhead(overlay, resolvedPlayhead) : null;
  const atCap = kfs.length >= MAX_KEYFRAMES && activeIdx === null;

  // Capture target id + playhead at slider gesture start to avoid stale-target edits.
  const gestureTargetRef = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    const clear = () => {
      gestureTargetRef.current = null;
    };
    window.addEventListener("pointerup", clear);
    window.addEventListener("pointercancel", clear);
    return () => {
      window.removeEventListener("pointerup", clear);
      window.removeEventListener("pointercancel", clear);
    };
  }, []);

  const insideKfs = kfs
    .map((kf) => overlay.start + kf.t)
    .filter((absT) => absT >= overlay.start - BLOCK_EPS_S && absT <= overlay.end + BLOCK_EPS_S);
  const prevAbsT =
    insideKfs.filter((absT) => absT < resolvedPlayhead - PLAYHEAD_TOL_S).at(-1) ?? null;
  const nextAbsT =
    insideKfs.find((absT) => absT > resolvedPlayhead + PLAYHEAD_TOL_S) ?? null;

  const curKfState = hasKfs ? keyframeState(kfs, resolvedPlayhead - overlay.start) : null;
  const curEase = activeIdx !== null ? kfs[activeIdx].ease : KF_TABLE.default_ease;
  const curveDisabled =
    locked || !insideBlock || activeIdx === null || activeIdx === kfs.length - 1;
  const sliderDisabled = locked || !insideBlock || atCap;
  const toggleDisabled = locked || !insideBlock || atCap;

  const captureTarget = () => {
    if (!locked && insideBlock) {
      gestureTargetRef.current = { id: overlay.id, at: resolvedPlayhead };
    }
  };

  return (
    <div className="editor-field">
      <h3 className="editor-lib-heading caps">Gerak</h3>

      <div className="editor-kf-row">
        <span>Keyframe</span>
        <button
          type="button"
          className="editor-kf-btn"
          aria-label="Keyframe sebelumnya"
          disabled={locked || prevAbsT === null || !onSeek}
          onClick={() => prevAbsT !== null && onSeek?.(prevAbsT)}
        >
          &lt;
        </button>
        <button
          type="button"
          className="editor-kf-btn"
          aria-label={activeIdx !== null ? "Hapus keyframe" : "Tambah keyframe"}
          aria-pressed={activeIdx !== null}
          disabled={toggleDisabled}
          onClick={() => {
            if (activeIdx !== null) {
              dispatch({
                type: "removeStickerKeyframe",
                id: overlay.id,
                index: activeIdx,
                at: resolvedPlayhead,
              });
            } else {
              dispatch({ type: "addStickerKeyframe", id: overlay.id, at: resolvedPlayhead });
            }
          }}
        >
          <span
            className={`editor-kf-diamond-glyph${activeIdx !== null ? " is-active" : ""}`}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          className="editor-kf-btn"
          aria-label="Keyframe berikutnya"
          disabled={locked || nextAbsT === null || !onSeek}
          onClick={() => nextAbsT !== null && onSeek?.(nextAbsT)}
        >
          &gt;
        </button>
        <span className="tabular">{formatClock(resolvedPlayhead)}</span>
      </div>

      {!insideBlock ? (
        <p className="editor-field-hint">Pindahkan playhead ke dalam blok stiker.</p>
      ) : atCap ? (
        <p className="editor-field-hint">Batas 20 keyframe per stiker</p>
      ) : null}

      <label className="editor-field">
        <span>Kurva</span>
        <select
          aria-label="Kurva"
          value={curEase}
          disabled={curveDisabled}
          onChange={(e) => {
            if (activeIdx === null || !isKeyframeEase(e.target.value)) return;
            dispatch({
              type: "setStickerKeyframeEase",
              id: overlay.id,
              index: activeIdx,
              ease: e.target.value,
            });
          }}
        >
          {KEYFRAME_EASES.map((easeName) => (
            <option key={easeName} value={easeName}>
              {KEYFRAME_EASE_LABELS[easeName]}
            </option>
          ))}
        </select>
      </label>

      {hasKfs && curKfState ? (
        <>
          <label className="editor-field">
            <span>{`Besar (${Math.round(curKfState.scale * 100)}%)`}</span>
            <div className="editor-slider-with-num" onPointerDownCapture={captureTarget}>
              <GestureSliderInput
                aria-label="Besar"
                min={10}
                max={400}
                step={5}
                value={Math.round(curKfState.scale * 100)}
                disabled={sliderDisabled}
                onPreviewValue={(v) => {
                  const target =
                    gestureTargetRef.current ?? { id: overlay.id, at: resolvedPlayhead };
                  preview({
                    type: "setStickerKeyframe",
                    id: target.id,
                    at: target.at,
                    patch: { scale: v / 100 },
                  });
                }}
                onCommit={() => {
                  gestureTargetRef.current = null;
                  commit();
                }}
              />
            </div>
          </label>

          <label className="editor-field">
            <span>{`Transp. (${Math.round(curKfState.opacity * 100)}%)`}</span>
            <div className="editor-slider-with-num" onPointerDownCapture={captureTarget}>
              <GestureSliderInput
                aria-label="Transp."
                min={0}
                max={100}
                step={5}
                value={Math.round(curKfState.opacity * 100)}
                disabled={sliderDisabled}
                onPreviewValue={(v) => {
                  const target =
                    gestureTargetRef.current ?? { id: overlay.id, at: resolvedPlayhead };
                  preview({
                    type: "setStickerKeyframe",
                    id: target.id,
                    at: target.at,
                    patch: { opacity: v / 100 },
                  });
                }}
                onCommit={() => {
                  gestureTargetRef.current = null;
                  commit();
                }}
              />
            </div>
          </label>
        </>
      ) : null}

      <button
        type="button"
        className="editor-btn"
        disabled={locked || !hasKfs}
        onClick={() =>
          dispatch({ type: "clearStickerKeyframes", id: overlay.id, at: resolvedPlayhead })
        }
      >
        Hapus semua keyframe
      </button>
    </div>
  );
}
