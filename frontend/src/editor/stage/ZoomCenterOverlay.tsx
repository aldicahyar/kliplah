import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type MutableRefObject, type RefObject } from "react";
import { useOutputCanvas } from "../CanvasContext";
import { DEFAULT_CANVAS, type OutputCanvas } from "../canvas";
import { clamp01, type EditAction } from "../doc";
import { GLITCH_OVERSCAN_SCALE, composeVideoFxFilter, computeGlitchShiftPx } from "../effectPreview";
import { COORD_SHIFT_STEP, COORD_STEP } from "../effectUi";
import { hasZoomPan, videoEffectState, zoomWindow, type ZoomEffect } from "../videoEffects";
import type { LayoutSegment } from "../../lib/layoutEdit";

export interface StageVideoFxVisual {
  scale: number;
  x0: number;
  y0: number;
  blur: number;
  glitch: number;
  wrapStyle: CSSProperties | undefined;
  filter: string | undefined;
  colorStyle: CSSProperties | null;
}

function composeVideoFxWrapStyle(
  scale: number,
  x0: number,
  y0: number,
  shiftPx: number,
  outputCanvas: OutputCanvas,
): CSSProperties | undefined {
  if (scale <= 1 && shiftPx === 0) {
    return undefined;
  }
  if (scale > 1) {
    const txPct = -((x0 * scale) / outputCanvas.width) * 100;
    const tyPct = -((y0 * scale) / outputCanvas.height) * 100;
    const base = `translate(${txPct.toFixed(4)}%, ${tyPct.toFixed(4)}%) scale(${Number(scale.toFixed(5))})`;
    const transform = shiftPx !== 0 ? `translateX(${shiftPx}px) ${base}` : base;
    return {
      transformOrigin: "0 0",
      transform,
      willChange: "transform",
    };
  }
  return {
    transformOrigin: "50% 50%",
    transform: `translateX(${shiftPx}px) scale(${GLITCH_OVERSCAN_SCALE})`,
    willChange: "transform",
  };
}

export function computeStageVideoFx(
  outTime: number,
  effects: ReadonlyArray<ZoomEffect>,
  segments: ReadonlyArray<LayoutSegment>,
  unzoomed: boolean,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): StageVideoFxVisual {
  const hasAny =
    effects.length > 0 || segments.some((s, i) => i > 0 && s.transition != null);
  if (!hasAny) {
    return {
      scale: 1,
      x0: 0,
      y0: 0,
      blur: 0,
      glitch: 0,
      wrapStyle: undefined,
      filter: undefined,
      colorStyle: null,
    };
  }
  const st = videoEffectState(outTime, effects, segments, outputCanvas);
  const scale = unzoomed ? 1 : st.scale;
  const x0 = unzoomed ? 0 : st.x0;
  const y0 = unzoomed ? 0 : st.y0;
  const shiftPx = unzoomed ? 0 : computeGlitchShiftPx(st.glitch, outTime);
  const wrapStyle = composeVideoFxWrapStyle(scale, x0, y0, shiftPx, outputCanvas);
  const filter = unzoomed ? undefined : composeVideoFxFilter(st.blur, st.glitch);
  const colorStyle: CSSProperties | null =
    st.alpha > 0 && st.color
      ? { backgroundColor: st.color, opacity: st.alpha }
      : null;

  return { scale, x0, y0, blur: st.blur, glitch: st.glitch, wrapStyle, filter, colorStyle };
}

export interface ZoomCenterOverlayProps {
  selectedZoom: ZoomEffect | null;
  fxScale: number;
  fxX0: number;
  fxY0: number;
  dragging: boolean;
  locked: boolean;
  trimPending: boolean;
  /** The part of the canvas the picture and its zoom fill: all of it, or what is left below a title panel. */
  area: OutputCanvas;
  canvasRef: RefObject<HTMLDivElement | null>;
  previewRef: MutableRefObject<((action: EditAction) => void) | undefined>;
  scheduleKbdCommit: () => void;
  onDragChange: (dragging: boolean) => void;
  startPointerSession: (
    pointerId: number,
    startClientX: number,
    startClientY: number,
    onFrame: (clientX: number, clientY: number, shiftKey: boolean) => boolean,
    onDone?: () => void,
  ) => void;
}

/**
 * Editorial crosshair marker and unzoomed viewport outline for the selected zoom block.
 */
export function ZoomCenterOverlay({
  selectedZoom,
  fxScale,
  fxX0,
  fxY0,
  dragging,
  locked,
  trimPending,
  area,
  canvasRef,
  previewRef,
  scheduleKbdCommit,
  onDragChange,
  startPointerSession,
}: ZoomCenterOverlayProps) {
  const outputCanvas = useOutputCanvas();
  const kbdCacheRef = useRef<Record<string, { x: number; y: number }>>({});
  const dragPointRef = useRef<"start" | "end">("start");

  useEffect(() => {
    kbdCacheRef.current = {};
  }, [selectedZoom?.id, selectedZoom?.x, selectedZoom?.y, selectedZoom?.end_x, selectedZoom?.end_y]);

  if (!selectedZoom) return null;

  const areaTop = outputCanvas.height - area.height;
  const areaShare = area.height / outputCanvas.height;
  const topPct = (y: number) => ((areaTop + y * area.height) / outputCanvas.height) * 100;
  const panOn = hasZoomPan(selectedZoom);
  const toVis = (px: number, py: number): [number, number] => [
    !dragging && fxScale > 1 ? (px - fxX0 / area.width) * fxScale : px,
    !dragging && fxScale > 1 ? (py - fxY0 / area.height) * fxScale : py,
  ];
  const [visAX, visAY] = toVis(selectedZoom.x, selectedZoom.y);
  const [visBX, visBY] = panOn
    ? toVis(selectedZoom.end_x ?? selectedZoom.x, selectedZoom.end_y ?? selectedZoom.y)
    : [visAX, visAY];

  const activePoint = dragging && panOn ? dragPointRef.current : "start";
  const outlineCx = activePoint === "end" ? (selectedZoom.end_x ?? selectedZoom.x) : selectedZoom.x;
  const outlineCy = activePoint === "end" ? (selectedZoom.end_y ?? selectedZoom.y) : selectedZoom.y;
  const [wx0, wy0] = dragging
    ? zoomWindow(selectedZoom.scale, outlineCx, outlineCy, area)
    : [0, 0];

  const handleMarkerKeyDown = (
    point: "start" | "end",
    e: KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (locked || trimPending) return;
    const isArrow =
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown";
    if (!isArrow) return;
    e.preventDefault();
    e.stopPropagation();
    const key = `${selectedZoom.id}:${point}`;
    const curX = point === "end" ? (selectedZoom.end_x ?? selectedZoom.x) : selectedZoom.x;
    const curY = point === "end" ? (selectedZoom.end_y ?? selectedZoom.y) : selectedZoom.y;
    const base = kbdCacheRef.current[key] ?? { x: curX, y: curY };
    const step = e.shiftKey ? COORD_SHIFT_STEP : COORD_STEP;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    const nx = clamp01(base.x + dx);
    const ny = clamp01(base.y + dy);
    if (nx === base.x && ny === base.y) return;
    kbdCacheRef.current[key] = { x: nx, y: ny };
    previewRef.current?.({
      type: "updateZoom",
      id: selectedZoom.id,
      patch: point === "end" ? { end_x: nx, end_y: ny } : { x: nx, y: ny },
    });
    scheduleKbdCommit();
  };

  const beginMarkerDrag = (
    point: "start" | "end",
    e: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (locked || trimPending) return;
    e.stopPropagation();
    const canvasBox = canvasRef.current?.getBoundingClientRect();
    if (!canvasBox || canvasBox.width <= 0 || canvasBox.height <= 0) return;
    const startX = point === "end" ? (selectedZoom.end_x ?? selectedZoom.x) : selectedZoom.x;
    const startY = point === "end" ? (selectedZoom.end_y ?? selectedZoom.y) : selectedZoom.y;
    const downClientX = e.clientX;
    const downClientY = e.clientY;
    const targetId = selectedZoom.id;
    dragPointRef.current = point;
    delete kbdCacheRef.current[`${targetId}:${point}`];
    startPointerSession(
      e.pointerId,
      downClientX,
      downClientY,
      (px, py) => {
        onDragChange(true);
        const nx = clamp01(startX + (px - downClientX) / canvasBox.width);
        const ny = clamp01(startY + (py - downClientY) / (canvasBox.height * areaShare));
        previewRef.current?.({
          type: "updateZoom",
          id: targetId,
          patch: point === "end" ? { end_x: nx, end_y: ny } : { x: nx, y: ny },
        });
        return nx === startX && ny === startY;
      },
      () => onDragChange(false),
    );
  };

  return (
    <>
      {dragging ? (
        <div
          data-testid="zoom-window-outline"
          className="editor-stage-zoom-outline"
          style={{
            left: `${((wx0 / area.width) * 100).toFixed(4)}%`,
            top: `${topPct(wy0 / area.height).toFixed(4)}%`,
            width: `${(100 / selectedZoom.scale).toFixed(4)}%`,
            height: `${((100 * areaShare) / selectedZoom.scale).toFixed(4)}%`,
          }}
          aria-hidden="true"
        />
      ) : null}
      {panOn ? (
        <svg
          data-testid="zoom-pan-line"
          className="editor-stage-motion-path"
          viewBox={`0 0 ${outputCanvas.width} ${outputCanvas.height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line
            x1={visAX * outputCanvas.width}
            y1={areaTop + visAY * area.height}
            x2={visBX * outputCanvas.width}
            y2={areaTop + visBY * area.height}
            stroke="var(--ink-soft)"
            strokeWidth="3"
          />
        </svg>
      ) : null}
      <button
        type="button"
        data-testid={panOn ? "zoom-center-marker-a" : "zoom-center-marker"}
        className="editor-stage-zoom-marker"
        aria-label={panOn ? "Pusat awal" : "Pusat zoom"}
        disabled={locked || trimPending}
        style={{ left: `${visAX * 100}%`, top: `${topPct(visAY)}%` }}
        onBlur={() => {
          delete kbdCacheRef.current[`${selectedZoom.id}:start`];
        }}
        onKeyDown={(e) => handleMarkerKeyDown("start", e)}
        onPointerDown={(e) => beginMarkerDrag("start", e)}
      >
        {panOn ? <span className="editor-stage-zoom-marker-label">A</span> : null}
      </button>
      {panOn ? (
        <button
          type="button"
          data-testid="zoom-center-marker-b"
          className="editor-stage-zoom-marker"
          aria-label="Pusat akhir"
          disabled={locked || trimPending}
          style={{ left: `${visBX * 100}%`, top: `${topPct(visBY)}%` }}
          onBlur={() => {
            delete kbdCacheRef.current[`${selectedZoom.id}:end`];
          }}
          onKeyDown={(e) => handleMarkerKeyDown("end", e)}
          onPointerDown={(e) => beginMarkerDrag("end", e)}
        >
          <span className="editor-stage-zoom-marker-label">B</span>
        </button>
      ) : null}
    </>
  );
}
