import { useMemo, type KeyboardEvent, type ReactNode } from "react";
import type { Overlay, ShapeStyle } from "../../lib/overlayEdit";
import { useOutputCanvas } from "../CanvasContext";
import { DEFAULT_CANVAS, type OutputCanvas } from "../canvas";
import { SHAPE_LABELS, legacyArrowContours, shapeContours, svgPath, type ShapeKind } from "../shapes";
import { animStyle, inOutAnimState } from "./AnimatedCaption";

export interface StageShapeProps {
  overlay: Overlay;
  stageKey: string;
  outTime: number;
  reducedMotion: boolean;
  isSelected: boolean;
  previewVisible: boolean;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  children?: ReactNode;
}

function readShapeStyle(overlay: Overlay): ShapeStyle {
  const s = (overlay.style ?? {}) as Partial<ShapeStyle>;
  return {
    shape: (s.shape ?? "rect") as ShapeKind,
    w: typeof s.w === "number" ? s.w : 260,
    h: typeof s.h === "number" ? s.h : 160,
    fill: s.fill === undefined ? "#FFD400" : s.fill,
    outline_color: typeof s.outline_color === "string" ? s.outline_color : "#FFFFFF",
    outline_width: typeof s.outline_width === "number" ? s.outline_width : 6,
    opacity: typeof s.opacity === "number" ? s.opacity : 1,
    animation: s.animation ?? null,
  };
}

/** Compose screen-space slide offsets inside an already-rotated element box. */
export function screenSpaceStyleFromAnim(
  st: ReturnType<typeof inOutAnimState>,
  overlayRotation: number,
  baseOpacity: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
) {
  const style = animStyle(st, 100 / outputCanvas.height);
  const finalOpacity = Number((baseOpacity * st.opacity).toFixed(4));
  if (
    style.transform &&
    overlayRotation !== 0 &&
    (Math.abs(st.dx) > 1e-4 || Math.abs(st.dy) > 1e-4)
  ) {
    style.transform = `rotate(${overlayRotation}deg) ${style.transform} rotate(${-overlayRotation}deg)`;
  }
  return {
    ...style,
    opacity: finalOpacity,
  };
}

export function screenSpaceInnerStyle(
  overlayRotation: number,
  baseOpacity: number,
  inType: string,
  outType: string,
  elapsed: number,
  total: number,
  reducedMotion: boolean,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
) {
  const st = inOutAnimState(inType, outType, elapsed, total, 0, reducedMotion);
  return screenSpaceStyleFromAnim(st, overlayRotation, baseOpacity, outputCanvas);
}

export function StageShape({
  overlay,
  stageKey,
  outTime,
  reducedMotion,
  isSelected,
  previewVisible,
  onKeyDown,
  children,
}: StageShapeProps) {
  const outputCanvas = useOutputCanvas();
  const st = readShapeStyle(overlay);
  const hollow = st.fill === null;
  const d = useMemo(() => {
    const contours = shapeContours(st.shape, st.w, st.h, {
      hollow,
      outlineWidth: st.outline_width,
    });
    return svgPath(contours);
  }, [st.shape, st.w, st.h, hollow, st.outline_width]);

  const inType = st.animation?.in ?? "none";
  const outType = st.animation?.out ?? "none";
  const stAnim = inOutAnimState(
    inType,
    outType,
    outTime - overlay.start,
    overlay.end - overlay.start,
    0,
    reducedMotion,
  );
  const innerStyle = screenSpaceStyleFromAnim(stAnim, overlay.rotation, st.opacity, outputCanvas);
  const animScale = stAnim.scale > 0.05 ? stAnim.scale : 1;
  const strokeWidth = !hollow && st.outline_width > 0 ? (st.outline_width * 2) / animScale : 0;
  const invisibleHollow = hollow && st.outline_width <= 0;

  return (
    <div
      role="group"
      tabIndex={0}
      aria-label={`Bentuk: ${SHAPE_LABELS[st.shape] ?? st.shape}`}
      data-stage-key={stageKey}
      className={`editor-stage-shape editor-stage-el${
        isSelected && !previewVisible ? " is-selected" : ""
      }`}
      style={{
        left: `${overlay.x * 100}%`,
        top: `${overlay.y * 100}%`,
        width: `${(st.w / outputCanvas.width) * 100}%`,
        height: `${(st.h / outputCanvas.height) * 100}%`,
        transform: `translate(-50%, -50%) rotate(${-overlay.rotation}deg)`,
      }}
      onKeyDown={onKeyDown}
    >
      <div className="editor-stage-shape-inner" style={innerStyle}>
        {invisibleHollow ? null : (
          <svg
            viewBox={`0 0 ${st.w} ${st.h}`}
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            style={{ display: "block", overflow: "visible", pointerEvents: "none" }}
            aria-hidden="true"
          >
            {hollow ? (
              <path d={d} fill={st.outline_color} fillRule="nonzero" />
            ) : (
              <path
                d={d}
                fill={st.fill ?? "#FFD400"}
                fillRule="nonzero"
                stroke={st.outline_width > 0 ? st.outline_color : undefined}
                strokeWidth={strokeWidth}
                paintOrder="stroke"
                strokeLinejoin="round"
              />
            )}
          </svg>
        )}
      </div>
      {children}
    </div>
  );
}

export function LegacyArrow({
  overlay,
  stageKey,
  isSelected,
  previewVisible,
  onKeyDown,
  children,
}: {
  overlay: Overlay;
  stageKey: string;
  isSelected: boolean;
  previewVisible: boolean;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  children?: ReactNode;
}) {
  const outputCanvas = useOutputCanvas();
  const s = overlay.style ?? {};
  const size = typeof s.size === "number" ? s.size : 160;
  const fill = typeof s.color === "string" ? s.color : "#FF3B3B";
  const outlineColor = typeof s.outline_color === "string" ? s.outline_color : "#FFFFFF";
  const outlineWidth = typeof s.outline_width === "number" ? s.outline_width : 6;
  const { w, h, d } = useMemo(() => {
    const res = legacyArrowContours(size);
    return { w: res.w, h: res.h, d: svgPath(res.contours) };
  }, [size]);

  return (
    <div
      role="group"
      tabIndex={0}
      aria-label="Panah"
      data-stage-key={stageKey}
      className={`editor-stage-placeholder-overlay editor-stage-el${
        isSelected && !previewVisible ? " is-selected" : ""
      }`}
      style={{
        left: `${overlay.x * 100}%`,
        top: `${overlay.y * 100}%`,
        width: `${(w / outputCanvas.width) * 100}%`,
        height: `${(h / outputCanvas.height) * 100}%`,
        transform: `translate(-50%, -50%) rotate(${-overlay.rotation}deg)`,
        border: "none",
        background: "transparent",
      }}
      onKeyDown={onKeyDown}
    >
      <svg
        viewBox={`0 0 ${w} ${h}`}
        width="100%"
        height="100%"
        preserveAspectRatio="none"
        style={{ display: "block", overflow: "visible", pointerEvents: "none" }}
        aria-hidden="true"
      >
        <path
          d={d}
          fill={fill}
          stroke={outlineWidth > 0 ? outlineColor : undefined}
          strokeWidth={outlineWidth > 0 ? outlineWidth * 2 : 0}
          paintOrder="stroke"
          strokeLinejoin="round"
        />
      </svg>
      {children}
    </div>
  );
}
