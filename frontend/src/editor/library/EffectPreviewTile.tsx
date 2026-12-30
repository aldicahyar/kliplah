import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type FocusEvent } from "react";
import { DEFAULT_CANVAS } from "../canvas";
import { ZoomMotionIcon } from "../effectIcons";
import {
  GLITCH_OVERSCAN_SCALE,
  GLITCH_SHIFT_MAX_PX,
  GLITCH_WAVE_FREQ_RAD_S,
  PREVIEW_SECOND_SHOT_TRANSFORM,
  TRANSITION_PREVIEW_META,
  ZOOM_PREVIEW_META,
  effectPreviewKey,
  evaluateEffectPreview,
  type EffectPreviewMeta,
  type EffectPreviewSample,
  type EffectPreviewTarget,
} from "../effectPreview";
import { useReducedMotion } from "../useReducedMotion";
import type { TransitionType } from "../videoEffects";

export const THUMB_W = 160;
export const THUMB_H = 90;

const MS_PER_S = 1000;
const GLITCH_THUMB_SHIFT_FRAC = 0.5;
const GLITCH_STILL_SHIFT_PX = 3;
const GHOST_RED_TINT = "#ff2a55";
const GHOST_CYAN_TINT = "#00e5ff";
const GHOST_OPACITY_SCALE = 0.72;
const BLUR_THUMB_SCALE = 0.65;

const TRANSITION_ICON_PATHS: Readonly<Record<TransitionType, string>> = {
  dip_black: "M2 5 L10 15 L18 5",
  dip_white: "M2 15 L10 5 L18 15",
  flash: "M10 2 V18 M3 10 H17 M5 5 L15 15 M15 5 L5 15",
  zoom_through: "M3 6 L8 10 L3 14 M17 6 L12 10 L17 14",
  flash_zoom: "M2 6 L7 10 L2 14 M18 6 L13 10 L18 14 M10 4 V16",
  double_flash: "M6 3 V17 M2 10 H10 M14 3 V17 M10 10 H18",
  warm_flash: "M10 6 A4 4 0 1 0 10 14 A4 4 0 1 0 10 6 M10 2 V4 M10 16 V18 M2 10 H4 M16 10 H18",
  dip_snap: "M2 6 H8 V14 H10 L18 6",
  blur_through: "M3 6 H17 M5 10 H15 M3 14 H17",
  glitch: "M2 7 H11 M7 10 H18 M3 13 H14",
};

function TransitionGlyph({ type }: { type: TransitionType }) {
  return (
    <svg width={12} height={12} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" strokeLinejoin="miter" className="editor-fx-icon" aria-hidden="true">
      <path d={TRANSITION_ICON_PATHS[type]} />
    </svg>
  );
}

function getTargetMeta(target: EffectPreviewTarget): EffectPreviewMeta {
  return target.kind === "zoom" ? ZOOM_PREVIEW_META[target.motion] : TRANSITION_PREVIEW_META[target.type];
}

function useTileClock(active: boolean): number {
  const [elapsedS, setElapsedS] = useState(0);
  useEffect(() => {
    if (!active) {
      setElapsedS(0);
      return;
    }
    setElapsedS(0);
    let frameId = 0;
    let originMs: number | null = null;
    let cancelled = false;
    const tick = (nowMs: number) => {
      if (cancelled) return;
      if (originMs === null) originMs = nowMs;
      setElapsedS(Math.max(0, (nowMs - originMs) / MS_PER_S));
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
    };
  }, [active]);
  return elapsedS;
}

function paintGhostCanvas(source: HTMLCanvasElement, dest: HTMLCanvasElement | null, tint: string): void {
  const ctx = dest?.getContext("2d");
  if (!ctx) return;
  try {
    ctx.clearRect(0, 0, THUMB_W, THUMB_H);
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(source, 0, 0, THUMB_W, THUMB_H);
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
    ctx.globalCompositeOperation = "source-over";
  } catch {
    // Guard non-canvas / mock environments
  }
}

function computeThumbGlitchShiftPx(glitch: number, elapsedS: number, moving: boolean): number {
  if (glitch <= 0) return 0;
  if (!moving) return GLITCH_STILL_SHIFT_PX;
  return Math.round(Math.sin(elapsedS * GLITCH_WAVE_FREQ_RAD_S) * glitch * GLITCH_SHIFT_MAX_PX * GLITCH_THUMB_SHIFT_FRAC);
}

function buildThumbVisual(sample: EffectPreviewSample, elapsedS: number, moving: boolean) {
  const glitchShiftPx = computeThumbGlitchShiftPx(sample.glitch, elapsedS, moving);
  const transforms: string[] = [];
  if (glitchShiftPx !== 0) transforms.push(`scale(${GLITCH_OVERSCAN_SCALE})`);
  if (sample.scale > 1) transforms.push(`scale(${Number(sample.scale.toFixed(4))})`);
  if (sample.secondShot) transforms.push(PREVIEW_SECOND_SHOT_TRANSFORM);
  const baseTransform = transforms.length > 0 ? transforms.join(" ") : undefined;
  const canvasStyle: CSSProperties | undefined =
    baseTransform || sample.blur > 0
      ? {
          transformOrigin: "50% 50%",
          transform: baseTransform,
          filter: sample.blur > 0 ? `blur(${(sample.blur * BLUR_THUMB_SCALE).toFixed(2)}px)` : undefined,
        }
      : undefined;
  const overlayStyle: CSSProperties | null =
    sample.alpha > 0 && sample.color ? { backgroundColor: sample.color, opacity: sample.alpha } : null;
  const ghostTransform = (offsetPx: number) =>
    baseTransform ? `translateX(${offsetPx}px) ${baseTransform}` : `translateX(${offsetPx}px)`;
  return { canvasStyle, overlayStyle, redGhostTransform: ghostTransform(-glitchShiftPx), cyanGhostTransform: ghostTransform(glitchShiftPx) };
}

export interface EffectPreviewTileProps {
  target: EffectPreviewTarget;
  label: string;
  disabled: boolean;
  hasFrame: boolean;
  frameVersion: number;
  registerCanvas: (key: string, canvas: HTMLCanvasElement | null) => void;
  onClick: () => void;
  onDragStart: (e: DragEvent<HTMLButtonElement>) => void;
  onPreview: (target: EffectPreviewTarget | null, sourceKey: string) => void;
}

/**
 * 16:9 thumbnail card for a single zoom or transition effect.
 * Outer wrapper handles hover so disabled tiles remain previewable while blocking click/drag.
 */
export const EffectPreviewTile = memo(function EffectPreviewTile({
  target,
  label,
  disabled,
  hasFrame,
  frameVersion,
  registerCanvas,
  onClick,
  onDragStart,
  onPreview,
}: EffectPreviewTileProps) {
  const previewKey = effectPreviewKey(target);
  const meta = getTargetMeta(target);
  const reducedMotion = useReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // A disabled button receives no blur event; clear only keyboard focus while keeping hover preview active.
  if (disabled && focused) setFocused(false);

  const previewing = hovered || focused;
  const moving = previewing && !reducedMotion;
  const elapsedS = useTileClock(moving);
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const redGhostRef = useRef<HTMLCanvasElement | null>(null);
  const cyanGhostRef = useRef<HTMLCanvasElement | null>(null);
  const wasPreviewingRef = useRef(false);
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;

  const setMainCanvasRef = useCallback((el: HTMLCanvasElement | null) => {
    mainCanvasRef.current = el;
    registerCanvas(previewKey, el);
  }, [previewKey, registerCanvas]);

  useEffect(() => {
    if (previewing) {
      wasPreviewingRef.current = true;
      onPreviewRef.current(target, previewKey);
    } else if (wasPreviewingRef.current) {
      wasPreviewingRef.current = false;
      onPreviewRef.current(null, previewKey);
    }
  }, [previewing, previewKey, target]);

  useEffect(() => () => {
    if (wasPreviewingRef.current) {
      wasPreviewingRef.current = false;
      onPreviewRef.current(null, previewKey);
    }
  }, [previewKey]);

  const sample = useMemo<EffectPreviewSample>(() => {
    if (previewing) {
      return evaluateEffectPreview(target, reducedMotion ? 0 : elapsedS, DEFAULT_CANVAS, reducedMotion);
    }
    return { scale: meta.stillScale, x0: 0, y0: 0, color: meta.stillColor, alpha: meta.stillAlpha, blur: meta.stillBlur, glitch: meta.stillGlitch, secondShot: false, progress: 0 };
  }, [previewing, target, reducedMotion, elapsedS, meta]);

  const showGhosts = sample.glitch > 0;
  useEffect(() => {
    if (!showGhosts || !hasFrame || !mainCanvasRef.current) return;
    paintGhostCanvas(mainCanvasRef.current, redGhostRef.current, GHOST_RED_TINT);
    paintGhostCanvas(mainCanvasRef.current, cyanGhostRef.current, GHOST_CYAN_TINT);
  }, [showGhosts, hasFrame, frameVersion]);

  const { canvasStyle, overlayStyle, redGhostTransform, cyanGhostTransform } = buildThumbVisual(sample, elapsedS, moving);
  const ghostOpacity = Number((sample.glitch * GHOST_OPACITY_SCALE).toFixed(3));
  const clampedProgress = Math.max(0, Math.min(1, sample.progress));

  return (
    <div className="editor-fx-tile-wrap" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button
        type="button"
        className="editor-fx-tile"
        disabled={disabled}
        draggable={!disabled}
        aria-label={label}
        onClick={onClick}
        onDragStart={onDragStart}
        onDragEnd={() => setHovered(false)}
        onFocus={(e: FocusEvent<HTMLButtonElement>) => setFocused(e.currentTarget.matches(":focus-visible"))}
        onBlur={() => setFocused(false)}
      >
        <span className="editor-fx-thumb-box" aria-hidden="true">
          <canvas ref={setMainCanvasRef} width={THUMB_W} height={THUMB_H} className="editor-fx-thumb-canvas" style={canvasStyle} />
          {showGhosts ? (
            <>
              <canvas ref={redGhostRef} width={THUMB_W} height={THUMB_H} className="editor-fx-thumb-ghost is-red" style={{ transformOrigin: "50% 50%", opacity: ghostOpacity, transform: redGhostTransform }} />
              <canvas ref={cyanGhostRef} width={THUMB_W} height={THUMB_H} className="editor-fx-thumb-ghost is-cyan" style={{ transformOrigin: "50% 50%", opacity: ghostOpacity, transform: cyanGhostTransform }} />
            </>
          ) : null}
          {overlayStyle ? <span className="editor-fx-thumb-overlay" style={overlayStyle} /> : null}
          <span className={`editor-fx-thumb-progress${moving ? " is-active" : ""}`}>
            <span className="editor-fx-thumb-progress-fill" style={{ transform: `scaleX(${clampedProgress.toFixed(4)})` }} />
          </span>
        </span>
        <span className="editor-fx-thumb-meta">
          <span className="editor-fx-thumb-title-row">
            {target.kind === "zoom" ? <ZoomMotionIcon motion={target.motion} size={12} /> : <TransitionGlyph type={target.type} />}
            <span className="editor-fx-thumb-label">{label}</span>
          </span>
          <span className="editor-fx-thumb-sub" aria-hidden="true">{meta.subLabel}</span>
        </span>
      </button>
    </div>
  );
});
