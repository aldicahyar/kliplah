import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type MutableRefObject, type RefObject } from "react";
import { clamp01, type EditAction } from "../doc";
import { COORD_SHIFT_STEP, COORD_STEP } from "../effectUi";
import { CANVAS, videoEffectState, zoomWindow, type ZoomEffect } from "../videoEffects";
import type { LayoutSegment } from "../../lib/layoutEdit";

export interface StageVideoFxVisual {
  scale: number;
  x0: number;
  y0: number;
  wrapStyle: CSSProperties | undefined;
  colorStyle: CSSProperties | null;
}

export function computeStageVideoFx(
  outTime: number,
  effects: ReadonlyArray<ZoomEffect>,
  segments: ReadonlyArray<LayoutSegment>,
  unzoomed: boolean,
): StageVideoFxVisual {
  const hasAny =
    effects.length > 0 || segments.some((s, i) => i > 0 && s.transition != null);
  if (!hasAny) {
    return { scale: 1, x0: 0, y0: 0, wrapStyle: undefined, colorStyle: null };
  }
  const st = videoEffectState(outTime, effects, segments);
  const scale = unzoomed ? 1 : st.scale;
  const x0 = unzoomed ? 0 : st.x0;
  const y0 = unzoomed ? 0 : st.y0;

  let wrapStyle: CSSProperties | undefined;
  if (scale > 1) {
    const txPct = -((x0 * scale) / CANVAS[0]) * 100;
    const tyPct = -((y0 * scale) / CANVAS[1]) * 100;
    wrapStyle = {
      transformOrigin: "0 0",
      transform: `translate(${txPct.toFixed(4)}%, ${tyPct.toFixed(4)}%) scale(${Number(scale.toFixed(5))})`,
      willChange: "transform",
    };
  }
  const colorStyle: CSSProperties | null =
    st.alpha > 0 && st.color
      ? { backgroundColor: st.color, opacity: st.alpha }
      : null;

  return { scale, x0, y0, wrapStyle, colorStyle };
}

export interface ZoomCenterOverlayProps {
  selectedZoom: ZoomEffect | null;
  fxScale: number;
  fxX0: number;
  fxY0: number;
  dragging: boolean;
  locked: boolean;
  trimPending: boolean;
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
  canvasRef,
  previewRef,
  scheduleKbdCommit,
  onDragChange,
  startPointerSession,
}: ZoomCenterOverlayProps) {
  const kbdCacheRef = useRef<Record<string, { x: number; y: number }>>({});

  useEffect(() => {
    kbdCacheRef.current = {};
  }, [selectedZoom?.id, selectedZoom?.x, selectedZoom?.y]);

  if (!selectedZoom) return null;

  const visX =
    !dragging && fxScale > 1
      ? (selectedZoom.x - fxX0 / CANVAS[0]) * fxScale
      : selectedZoom.x;
  const visY =
    !dragging && fxScale > 1
      ? (selectedZoom.y - fxY0 / CANVAS[1]) * fxScale
      : selectedZoom.y;

  const [wx0, wy0] = dragging
    ? zoomWindow(selectedZoom.scale, selectedZoom.x, selectedZoom.y)
    : [0, 0];

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (locked || trimPending) return;
    const isArrow =
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown";
    if (!isArrow) return;
    e.preventDefault();
    e.stopPropagation();
    const base = kbdCacheRef.current[selectedZoom.id] ?? {
      x: selectedZoom.x,
      y: selectedZoom.y,
    };
    const step = e.shiftKey ? COORD_SHIFT_STEP : COORD_STEP;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    const next = { x: clamp01(base.x + dx), y: clamp01(base.y + dy) };
    if (next.x === base.x && next.y === base.y) return;
    kbdCacheRef.current[selectedZoom.id] = next;
    previewRef.current?.({
      type: "updateZoom",
      id: selectedZoom.id,
      patch: next,
    });
    scheduleKbdCommit();
  };

  return (
    <>
      {dragging ? (
        <div
          data-testid="zoom-window-outline"
          className="editor-stage-zoom-outline"
          style={{
            left: `${((wx0 / CANVAS[0]) * 100).toFixed(4)}%`,
            top: `${((wy0 / CANVAS[1]) * 100).toFixed(4)}%`,
            width: `${(100 / selectedZoom.scale).toFixed(4)}%`,
            height: `${(100 / selectedZoom.scale).toFixed(4)}%`,
          }}
          aria-hidden="true"
        />
      ) : null}
      <button
        type="button"
        data-testid="zoom-center-marker"
        className="editor-stage-zoom-marker"
        aria-label="Pusat zoom"
        disabled={locked || trimPending}
        style={{
          left: `${visX * 100}%`,
          top: `${visY * 100}%`,
        }}
        onBlur={() => {
          delete kbdCacheRef.current[selectedZoom.id];
        }}
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => {
          if (locked || trimPending) return;
          e.stopPropagation();
          const canvasBox = canvasRef.current?.getBoundingClientRect();
          if (!canvasBox || canvasBox.width <= 0 || canvasBox.height <= 0) return;
          const startX = selectedZoom.x;
          const startY = selectedZoom.y;
          const downClientX = e.clientX;
          const downClientY = e.clientY;
          const targetId = selectedZoom.id;
          delete kbdCacheRef.current[targetId];
          startPointerSession(
            e.pointerId,
            downClientX,
            downClientY,
            (px, py) => {
              onDragChange(true);
              const nx = clamp01(startX + (px - downClientX) / canvasBox.width);
              const ny = clamp01(startY + (py - downClientY) / canvasBox.height);
              previewRef.current?.({
                type: "updateZoom",
                id: targetId,
                patch: { x: nx, y: ny },
              });
              return nx === startX && ny === startY;
            },
            () => onDragChange(false),
          );
        }}
      />
    </>
  );
}
