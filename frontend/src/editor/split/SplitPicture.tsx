import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { PixelBox, SourceSize } from "../../lib/framing";
import type { FaceBox, Point } from "../../lib/peopleSplit";
import { faceAt } from "./splitDraft";
import { boxAt, boxToSelect } from "./splitHits";
import type { SplitDraftControls } from "./useSplitDraft";

export interface SplitPictureProps {
  pictureRef: RefObject<HTMLDivElement | null>;
  url: string;
  src: SourceSize;
  faces: FaceBox[];
  /** Crops of the people in source pixels. */
  crops: PixelBox[];
  draft: SplitDraftControls;
  onLoad: (image: HTMLImageElement) => void;
  onError: () => void;
}

const DRAG_START_PX = 4;
const WHEEL_ZOOM_STEP = 0.05;
const ARROW_STEP = 0.01;
const ARROW_STEP_SHIFT = 0.05;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const toPct = (share: number) => `${share * 100}%`;

function boxStyle(box: PixelBox, src: SourceSize): CSSProperties {
  return {
    left: toPct(box.x / src.width),
    top: toPct(box.y / src.height),
    width: toPct(box.width / src.width),
    height: toPct(box.height / src.height),
  };
}

function faceStyle(face: FaceBox): CSSProperties {
  return {
    left: toPct(face.x0), top: toPct(face.y0), width: toPct(face.x1 - face.x0), height: toPct(face.y1 - face.y0),
  };
}

/** Place of the pointer as shares of the picture, or `null` while it has no size. */
function pointOn(element: HTMLElement, event: { clientX: number; clientY: number }): Point | null {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

/** The source picture: a click picks people, their numbered crops can be dragged and enlarged. */
export function SplitPicture({ pictureRef, url, src, faces, crops, draft, onLoad, onError }: SplitPictureProps) {
  const latest = { draft, crops, src };
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const wasDraggedRef = useRef(false);
  const stopDragRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopDragRef.current?.(), []);

  useEffect(() => {
    const picture = pictureRef.current;
    if (!picture) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { draft: now, crops: boxes, src: size } = latestRef.current;
      const point = pointOn(picture, event);
      if (!point) return;
      const index = boxAt({ x: point.x * size.width, y: point.y * size.height }, boxes, now.selected) ?? now.selected;
      if (index === null) return;
      now.zoom(index, now.people[index].zoom + (event.deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP));
    };
    // React listens passively, which cannot keep the page from zooming.
    picture.addEventListener("wheel", onWheel, { passive: false });
    return () => picture.removeEventListener("wheel", onWheel);
  }, [pictureRef]);

  const inSource = (point: Point): Point => ({ x: point.x * src.width, y: point.y * src.height });

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    wasDraggedRef.current = false;
    stopDragRef.current?.();
    const picture = event.currentTarget;
    const start = pointOn(picture, event);
    if (event.button !== 0 || !start) return;
    const index = boxAt(inSource(start), crops, draft.selected);
    if (index === null) return;
    const crop = crops[index];
    const middle = { x: (crop.x + crop.width / 2) / src.width, y: (crop.y + crop.height / 2) / src.height };
    const { clientX, clientY } = event;
    const onMove = (move: globalThis.PointerEvent) => {
      if (Math.hypot(move.clientX - clientX, move.clientY - clientY) >= DRAG_START_PX) wasDraggedRef.current = true;
      const now = pointOn(picture, move);
      if (!wasDraggedRef.current || !now) return;
      draft.place(index, middle.x + now.x - start.x, middle.y + now.y - start.y);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      stopDragRef.current = null;
    };
    // On the window, so that the drag goes on outside the picture and the buttons on it still get their clicks.
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    stopDragRef.current = stop;
  };

  const handleClickCapture = (event: MouseEvent) => {
    // The end of a drag is not a click; a click by keyboard has no detail.
    if (wasDraggedRef.current && event.detail > 0) event.stopPropagation();
    wasDraggedRef.current = false;
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest("button")) return;
    const point = pointOn(event.currentTarget, event);
    if (!point) return;
    const box = boxToSelect(inSource(point), crops);
    if (box !== null) {
      draft.select(box);
      return;
    }
    const face = faceAt(point, faces, src, draft.taken);
    draft.add(point, face === null ? null : faces[face]);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (draft.selected === null) return;
    const arrow = ARROWS[event.key];
    if (arrow) {
      event.preventDefault();
      const step = event.shiftKey ? ARROW_STEP_SHIFT : ARROW_STEP;
      draft.pan(draft.selected, arrow[0] * step, arrow[1] * step);
    } else if (event.key === "Delete") {
      event.preventDefault();
      draft.remove(draft.selected);
      // The focused button may belong to the crop that is gone.
      pictureRef.current?.focus();
    }
  };

  return (
    <div
      ref={pictureRef}
      className="split-picture"
      role="group"
      aria-label="Gambar untuk memilih orang"
      tabIndex={0}
      style={{ aspectRatio: `${src.width} / ${src.height}` }}
      onPointerDown={handlePointerDown}
      onClickCapture={handleClickCapture}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      <img src={url} alt="" draggable={false} onLoad={(event) => onLoad(event.currentTarget)} onError={onError} />
      {crops.map((crop, i) => (
        <div
          key={draft.ids[i]}
          className={`split-box${draft.selected === i ? " is-selected" : ""}`}
          style={boxStyle(crop, src)}
        >
          <button
            type="button"
            className="split-box-number"
            aria-label={`Orang ${i + 1}`}
            aria-pressed={draft.selected === i}
            onClick={() => draft.select(i)}
          >
            {i + 1}
          </button>
        </div>
      ))}
      {faces.map((face, i) => (
        <button
          key={`${face.x0}-${face.y0}`}
          type="button"
          className="split-face"
          aria-label={`Orang terdeteksi ${i + 1}`}
          aria-pressed={draft.taken[i] !== null}
          style={faceStyle(face)}
          onClick={() => draft.add({ x: (face.x0 + face.x1) / 2, y: (face.y0 + face.y1) / 2 }, face)}
        />
      ))}
    </div>
  );
}
