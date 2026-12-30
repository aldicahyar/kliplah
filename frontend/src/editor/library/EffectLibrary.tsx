import { useCallback, useEffect, useRef, useState } from "react";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { nearestJoinIndex, zoomAddability } from "../doc";
import type { EffectPreviewTarget } from "../effectPreview";
import { setEffectDragData } from "../effectUi";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import {
  TRANSITION_DEFAULT_DURATION,
  TRANSITION_LABELS,
  TRANSITION_TYPES,
  ZOOM_MOTION_LABELS,
  ZOOM_MOTIONS,
  type TransitionType,
  type ZoomMotion,
} from "../videoEffects";
import { EffectPreviewTile, THUMB_H, THUMB_W } from "./EffectPreviewTile";

export interface EffectLibraryProps {
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  playerTime: number;
  playerPlaying?: boolean;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  dispatch: (action: EditAction) => void;
  getFrameSource?: () => HTMLVideoElement | null;
  onPreviewEffect?: (target: EffectPreviewTarget | null) => void;
}

const ZOOM_DISABLED_REASONS: Record<"inside" | "noRoom" | "cap", string> = {
  inside: "Sudah ada zoom di posisi ini",
  noRoom: "Ruang kosong kurang dari 0,2 detik",
  cap: "Batas 30 zoom per klip",
};

const ZOOM_TARGETS: Readonly<Record<ZoomMotion, EffectPreviewTarget>> = {
  instant: { kind: "zoom", motion: "instant" },
  smooth: { kind: "zoom", motion: "smooth" },
  slow: { kind: "zoom", motion: "slow" },
  zoom_out: { kind: "zoom", motion: "zoom_out" },
  breathe: { kind: "zoom", motion: "breathe" },
  crash: { kind: "zoom", motion: "crash" },
  pulse: { kind: "zoom", motion: "pulse" },
};

const TRANSITION_TARGETS: Readonly<Record<TransitionType, EffectPreviewTarget>> = {
  dip_black: { kind: "transition", type: "dip_black" },
  dip_white: { kind: "transition", type: "dip_white" },
  flash: { kind: "transition", type: "flash" },
  zoom_through: { kind: "transition", type: "zoom_through" },
  flash_zoom: { kind: "transition", type: "flash_zoom" },
  double_flash: { kind: "transition", type: "double_flash" },
  warm_flash: { kind: "transition", type: "warm_flash" },
  dip_snap: { kind: "transition", type: "dip_snap" },
  blur_through: { kind: "transition", type: "blur_through" },
  glitch: { kind: "transition", type: "glitch" },
};

function NOOP_PREVIEW(): void {}

/**
 * Editorial library tab for adding zoom blocks and frame-join transitions with live hover previews.
 */
export function EffectLibrary({
  doc,
  ctx,
  locked,
  playerTime,
  playerPlaying = false,
  selection,
  onSelect,
  dispatch,
  getFrameSource,
  onPreviewEffect,
}: EffectLibraryProps) {
  const addability = zoomAddability(doc, playerTime, ctx.duration);
  const zoomDisabled = locked || !addability.ok;
  const hasJoins = doc.layout_segments.length >= 2;
  const transDisabled = locked || !hasJoins;

  const canvasRefs = useRef<Record<string, HTMLCanvasElement | null>>({});
  const initialCapturedRef = useRef(false);
  const activePreviewKeyRef = useRef<string | null>(null);
  const onPreviewEffectRef = useRef(onPreviewEffect);
  onPreviewEffectRef.current = onPreviewEffect;
  const [hasFrame, setHasFrame] = useState(false);
  const [frameVersion, setFrameVersion] = useState(0);

  const handlePreview = useCallback((target: EffectPreviewTarget | null, sourceKey: string) => {
    if (target !== null) {
      activePreviewKeyRef.current = sourceKey;
      onPreviewEffectRef.current?.(target);
      return;
    }
    if (activePreviewKeyRef.current === sourceKey) {
      activePreviewKeyRef.current = null;
      onPreviewEffectRef.current?.(null);
    }
  }, []);

  useEffect(() => {
    return () => {
      activePreviewKeyRef.current = null;
      onPreviewEffectRef.current?.(null);
    };
  }, []);

  const registerCanvas = useCallback((key: string, canvas: HTMLCanvasElement | null) => {
    canvasRefs.current[key] = canvas;
  }, []);

  const captureThumbs = useCallback(() => {
    const video = getFrameSource?.();
    if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const targetAspect = THUMB_W / THUMB_H;
    const srcAspect = vw / vh;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (srcAspect > targetAspect) {
      sw = Math.round(vh * targetAspect);
      sx = Math.round((vw - sw) / 2);
    } else if (srcAspect < targetAspect) {
      sh = Math.round(vw / targetAspect);
      sy = Math.round((vh - sh) / 2);
    }
    let drewAny = false;
    for (const canvas of Object.values(canvasRefs.current)) {
      if (!canvas) continue;
      const canvasCtx = canvas.getContext("2d");
      if (!canvasCtx) continue;
      try {
        canvasCtx.drawImage(video, sx, sy, sw, sh, 0, 0, THUMB_W, THUMB_H);
        drewAny = true;
      } catch {
        // Guard non-canvas / mock environments
      }
    }
    if (drewAny) {
      initialCapturedRef.current = true;
      setHasFrame(true);
      setFrameVersion((v) => v + 1);
    }
  }, [getFrameSource]);

  useEffect(() => {
    if (playerPlaying) {
      if (!initialCapturedRef.current) captureThumbs();
      return;
    }
    captureThumbs();
    const video = getFrameSource?.();
    if (!video || typeof video.addEventListener !== "function") return;
    const onFrameReady = () => captureThumbs();
    video.addEventListener("seeked", onFrameReady);
    video.addEventListener("loadeddata", onFrameReady);
    return () => {
      video.removeEventListener("seeked", onFrameReady);
      video.removeEventListener("loadeddata", onFrameReady);
    };
  }, [captureThumbs, getFrameSource, playerPlaying, playerTime]);

  const selectedTransition =
    selection?.kind === "transition"
      ? (doc.layout_segments[selection.index]?.transition ?? null)
      : null;

  const handleAddZoom = (motion: ZoomMotion) => {
    if (zoomDisabled) return;
    const id = nextOverlayId();
    dispatch({ type: "addZoom", t: playerTime, motion, id });
    onSelect({ kind: "effect", id });
  };

  const handleSetTransition = (type: TransitionType) => {
    if (transDisabled) return;
    const idx = nearestJoinIndex(doc.layout_segments, playerTime);
    if (idx === null) return;
    dispatch({
      type: "setTransition",
      index: idx,
      transition: { type, duration: TRANSITION_DEFAULT_DURATION[type] },
    });
    onSelect({ kind: "transition", index: idx });
  };

  const previewHandler = onPreviewEffect ? handlePreview : NOOP_PREVIEW;

  return (
    <div className="editor-lib-panel">
      <section className="editor-fx-section">
        <h2 className="editor-lib-heading caps">Zoom</h2>
        <div className="editor-fx-grid">
          {ZOOM_MOTIONS.map((motion) => (
            <EffectPreviewTile
              key={motion}
              target={ZOOM_TARGETS[motion]}
              label={ZOOM_MOTION_LABELS[motion]}
              disabled={zoomDisabled}
              hasFrame={hasFrame}
              frameVersion={0}
              registerCanvas={registerCanvas}
              onClick={() => handleAddZoom(motion)}
              onDragStart={(e) => {
                if (zoomDisabled) {
                  e.preventDefault();
                  return;
                }
                setEffectDragData(e, { kind: "zoom", motion });
              }}
              onPreview={previewHandler}
            />
          ))}
        </div>
        {!addability.ok ? (
          <p className="key-footnote" role="status">
            {ZOOM_DISABLED_REASONS[addability.reason]}
          </p>
        ) : null}
      </section>

      <section className="editor-fx-section">
        <h2 className="editor-lib-heading caps">Transisi</h2>
        <div className="editor-fx-grid">
          {TRANSITION_TYPES.map((type) => (
            <EffectPreviewTile
              key={type}
              target={TRANSITION_TARGETS[type]}
              label={TRANSITION_LABELS[type]}
              disabled={transDisabled}
              hasFrame={hasFrame}
              frameVersion={type === "glitch" ? frameVersion : 0}
              registerCanvas={registerCanvas}
              onClick={() => handleSetTransition(type)}
              onDragStart={(e) => {
                if (transDisabled) {
                  e.preventDefault();
                  return;
                }
                setEffectDragData(e, { kind: "transition", type });
              }}
              onPreview={previewHandler}
            />
          ))}
        </div>
        {!hasJoins ? (
          <p className="key-footnote" role="status">
            Belum ada sambungan. Potong bagian bingkai dulu.
          </p>
        ) : null}
        <button
          type="button"
          className="editor-btn"
          disabled={locked || !selectedTransition}
          onClick={() => {
            if (!selectedTransition || locked) return;
            dispatch({
              type: "applyTransitionToAll",
              transition: { ...selectedTransition },
            });
          }}
        >
          Pakai di semua sambungan
        </button>
      </section>
    </div>
  );
}
