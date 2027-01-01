import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import {
  dragCropRect,
  resizeCropRect,
  type CanvasSize,
  type CropHandle,
  type CropRect,
} from "../../cover/freeCrop";

type DragMode = "move" | CropHandle;

interface PointerDragState {
  mode: DragMode;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startCrop: CropRect;
  stageWidth: number;
  stageHeight: number;
}

interface HandleDef {
  id: CropHandle;
  label: string;
  leftPct: (rect: CropRect) => number;
  topPct: (rect: CropRect) => number;
}

const STAGE_MAX_WIDTH_PX = 540;
const STAGE_MAX_HEIGHT_PX = 440;
const KEYBOARD_STEP = 0.01;
const KEYBOARD_FAST_STEP = 0.05;
const PCT = 100;

const HANDLES: ReadonlyArray<HandleDef> = [
  { id: "n", label: "Tarik sisi atas", leftPct: (r) => ((r.x0 + r.x1) / 2) * PCT, topPct: (r) => r.y0 * PCT },
  { id: "s", label: "Tarik sisi bawah", leftPct: (r) => ((r.x0 + r.x1) / 2) * PCT, topPct: (r) => r.y1 * PCT },
  { id: "e", label: "Tarik sisi kanan", leftPct: (r) => r.x1 * PCT, topPct: (r) => ((r.y0 + r.y1) / 2) * PCT },
  { id: "w", label: "Tarik sisi kiri", leftPct: (r) => r.x0 * PCT, topPct: (r) => ((r.y0 + r.y1) / 2) * PCT },
  { id: "nw", label: "Tarik sudut kiri atas", leftPct: (r) => r.x0 * PCT, topPct: (r) => r.y0 * PCT },
  { id: "ne", label: "Tarik sudut kanan atas", leftPct: (r) => r.x1 * PCT, topPct: (r) => r.y0 * PCT },
  { id: "sw", label: "Tarik sudut kiri bawah", leftPct: (r) => r.x0 * PCT, topPct: (r) => r.y1 * PCT },
  { id: "se", label: "Tarik sudut kanan bawah", leftPct: (r) => r.x1 * PCT, topPct: (r) => r.y1 * PCT },
];

function arrowDelta(key: string, step: number): readonly [number, number] | null {
  switch (key) {
    case "ArrowLeft":
      return [-step, 0];
    case "ArrowRight":
      return [step, 0];
    case "ArrowUp":
      return [0, -step];
    case "ArrowDown":
      return [0, step];
    default:
      return null;
  }
}

function setCaptureSafe(target: Element, pointerId: number): void {
  if (typeof target.setPointerCapture !== "function") return;
  try {
    target.setPointerCapture(pointerId);
  } catch (error) {
    // Synthetic pointer events in tests or cancelled pointers may lack an active pointer id.
    if (!(error instanceof DOMException)) throw error;
  }
}

function releaseCaptureSafe(target: Element, pointerId: number): void {
  if (typeof target.releasePointerCapture !== "function") return;
  if (typeof target.hasPointerCapture === "function" && !target.hasPointerCapture(pointerId)) return;
  try {
    target.releasePointerCapture(pointerId);
  } catch (error) {
    // Pointer capture may already have been released by the browser before pointerup.
    if (!(error instanceof DOMException)) throw error;
  }
}

function applyDragMode(rect: CropRect, mode: DragMode, dx: number, dy: number): CropRect {
  return mode === "move" ? dragCropRect(rect, dx, dy) : resizeCropRect(rect, mode, dx, dy);
}

function sourceAspectOf(sourceSize: CanvasSize): number {
  const { width, height } = sourceSize;
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? width / height
    : 16 / 9;
}

export interface FreeCropCanvasProps {
  sourceUrl: string;
  sourceSize: CanvasSize;
  crop: CropRect;
  cropRef: RefObject<CropRect>;
  disabled: boolean;
  onUpdateCrop: (next: CropRect) => void;
  onCommitCrop: (next: CropRect) => void;
  onDraggingChange: (dragging: boolean) => void;
  onSourceLoad?: (size: CanvasSize) => void;
  onSourceError?: () => void;
}

/** Interactive source frame canvas with dimmed outside mask, center drag box, and 8 independent handles. */
export function FreeCropCanvas({
  sourceUrl,
  sourceSize,
  crop,
  cropRef,
  disabled,
  onUpdateCrop,
  onCommitCrop,
  onDraggingChange,
  onSourceLoad,
  onSourceError,
}: FreeCropCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<PointerDragState | null>(null);
  const onDraggingChangeRef = useRef(onDraggingChange);
  onDraggingChangeRef.current = onDraggingChange;
  const aspect = sourceAspectOf(sourceSize);
  const stageMaxWidthPx = Math.round(Math.min(STAGE_MAX_WIDTH_PX, STAGE_MAX_HEIGHT_PX * aspect));

  useEffect(() => () => {
    dragRef.current = null;
    onDraggingChangeRef.current(false);
  }, []);

  const handlePointerDown = (mode: DragMode) => (event: PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCrop: cropRef.current,
      stageWidth: rect.width,
      stageHeight: rect.height,
    };
    onDraggingChange(true);
    setCaptureSafe(event.currentTarget, event.pointerId);
  };

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = (event.clientX - drag.startClientX) / drag.stageWidth;
    const dy = (event.clientY - drag.startClientY) / drag.stageHeight;
    onUpdateCrop(applyDragMode(drag.startCrop, drag.mode, dx, dy));
  };

  const finishDrag = (commit: boolean) => (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    onDraggingChange(false);
    releaseCaptureSafe(event.currentTarget, event.pointerId);
    if (commit) onCommitCrop(cropRef.current);
  };

  const handleKeyDown = (mode: DragMode) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const step = event.shiftKey ? KEYBOARD_FAST_STEP : KEYBOARD_STEP;
    const delta = arrowDelta(event.key, step);
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const next = applyDragMode(cropRef.current, mode, delta[0], delta[1]);
    onUpdateCrop(next);
    onCommitCrop(next);
  };

  const topPct = `${crop.y0 * PCT}%`;
  const midHeightPct = `${(crop.y1 - crop.y0) * PCT}%`;
  const boxStyle = {
    left: `${crop.x0 * PCT}%`,
    top: topPct,
    width: `${(crop.x1 - crop.x0) * PCT}%`,
    height: midHeightPct,
  };

  return (
    <div className="cover-crop-stage-well">
      <div
        ref={stageRef}
        className="cover-crop-canvas"
        style={{ aspectRatio: String(aspect), maxWidth: `${stageMaxWidthPx}px` }}
      >
        <img
          className="cover-crop-source"
          src={sourceUrl}
          alt="Frame sumber untuk diatur potongannya"
          draggable={false}
          onLoad={(event) => {
            const img = event.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              onSourceLoad?.({ width: img.naturalWidth, height: img.naturalHeight });
            }
          }}
          onError={() => onSourceError?.()}
        />
        <div className="cover-crop-mask" aria-hidden="true" style={{ left: 0, top: 0, width: "100%", height: topPct }} />
        <div
          className="cover-crop-mask"
          aria-hidden="true"
          style={{ left: 0, top: `${crop.y1 * PCT}%`, width: "100%", height: `${(1 - crop.y1) * PCT}%` }}
        />
        <div
          className="cover-crop-mask"
          aria-hidden="true"
          style={{ left: 0, top: topPct, width: `${crop.x0 * PCT}%`, height: midHeightPct }}
        />
        <div
          className="cover-crop-mask"
          aria-hidden="true"
          style={{ left: `${crop.x1 * PCT}%`, top: topPct, width: `${(1 - crop.x1) * PCT}%`, height: midHeightPct }}
        />
        <button
          type="button"
          className="cover-crop-box"
          aria-label="Geser area potong"
          disabled={disabled}
          style={boxStyle}
          onPointerDown={handlePointerDown("move")}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag(true)}
          onPointerCancel={finishDrag(false)}
          onLostPointerCapture={finishDrag(false)}
          onKeyDown={handleKeyDown("move")}
        />
        {HANDLES.map((handle) => (
          <button
            key={handle.id}
            type="button"
            className={`cover-crop-handle is-${handle.id}`}
            aria-label={handle.label}
            disabled={disabled}
            style={{ left: `${handle.leftPct(crop)}%`, top: `${handle.topPct(crop)}%` }}
            onPointerDown={handlePointerDown(handle.id)}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag(true)}
            onPointerCancel={finishDrag(false)}
            onLostPointerCapture={finishDrag(false)}
            onKeyDown={handleKeyDown(handle.id)}
          />
        ))}
      </div>
    </div>
  );
}
