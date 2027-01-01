import { useId, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { sanitizeAssText } from "../../lib/assText";
import { measureNameLabel, nameLabelLayout, type NameLabelStyle, type NameSpan } from "../../lib/nameLabel";
import { TITLE_PANEL_LOOKS } from "../../lib/titlePanel";
import type { OutputCanvas } from "../canvas";
import { fontMetrics } from "../captionLayout";
import type { BoxRect } from "../textBox";
import { arrowDelta } from "./sourceLabelGesture";
import { movedLabelPosition, useNameLabelDrag, type NameLabelDragCallback } from "./useNameLabelDrag";

export interface NameLabelLayerProps {
  spans: NameSpan[];
  time: number;
  style: NameLabelStyle;
  minY: number;
  canvas: OutputCanvas;
  selected?: boolean;
  interactive?: boolean;
  onSelect?: () => void;
  onDrag?: NameLabelDragCallback;
  onDragCancel?: () => void;
  /** New position after an arrow key on the selected label; repeated presses are saved together. */
  onNudge?: (x: number, y: number) => void;
}

const ROLE_OPACITY = 0.85;
const TRANSPARENT_SHADOW_PX = 4;

/** SVG layer for active person-name labels matching `backend/app/pipeline/ass_name_label.py`. */
export function NameLabelLayer({
  spans,
  time,
  style,
  minY,
  canvas,
  selected = false,
  interactive = false,
  onSelect,
  onDrag,
  onDragCancel,
  onNudge,
}: NameLabelLayerProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const rawId = useId();
  const shadowId = `name-shadow-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const beginDrag = useNameLabelDrag(svgRef, canvas, interactive, { onDrag, onDragCancel, onSelect });
  const nudge = (e: ReactKeyboardEvent<SVGGElement>, rect: BoxRect, region: BoxRect) => {
    const delta = selected && onNudge ? arrowDelta(e.key, e.shiftKey, canvas) : null;
    if (!delta) return;
    e.preventDefault();
    e.stopPropagation();
    const next = movedLabelPosition(rect, region, delta[0], delta[1]);
    onNudge?.(next.x, next.y);
  };
  const active = spans.filter((span) => time >= span.start && time < span.end);
  if (active.length === 0) return null;

  const lookCfg = TITLE_PANEL_LOOKS.get(style.look)?.name_label;
  const hasLine = Boolean(lookCfg?.line);
  const radius = lookCfg?.radius ?? 0;
  const tilt = lookCfg?.tilt ?? 0;
  const hasBg = style.background !== null;
  const emScale = fontMetrics(style.fontFamily).ass_em_scale;

  return (
    <svg
      ref={svgRef}
      data-testid="name-label-layer"
      viewBox={`0 0 ${canvas.width} ${canvas.height}`}
      preserveAspectRatio="none"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 2 }}
    >
      {!hasBg ? (
        <defs>
          <filter id={shadowId} x="-20%" y="-20%" width="150%" height="150%">
            <feDropShadow dx={TRANSPARENT_SHADOW_PX} dy={TRANSPARENT_SHADOW_PX} stdDeviation={0} floodColor="#000000" />
          </filter>
        </defs>
      ) : null}

      {active.map((span) => {
        const cleanName = sanitizeAssText(span.person.name).trim();
        if (!cleanName) return null;
        const cleanRole = sanitizeAssText(span.person.role).trim();
        const layout = nameLabelLayout(span.person, style, span.region, span.isFirst ? minY : 0);
        const metrics = measureNameLabel(cleanName, cleanRole, style, layout.size);
        const { rect } = layout;
        const cx = rect.x + rect.w / 2;
        const cy = rect.y + rect.h / 2;
        const textX = rect.x + metrics.lineW + metrics.padH;
        const key = `${span.region.x}-${span.region.y}-${span.start}-${cleanName}`;

        return (
          <g
            key={key}
            data-stage-key="nameLabel"
            role={interactive ? "group" : undefined}
            aria-label={interactive ? `Nama orang: ${cleanName}` : undefined}
            tabIndex={interactive ? 0 : undefined}
            transform={tilt !== 0 ? `rotate(${tilt} ${cx} ${cy})` : undefined}
            style={{ pointerEvents: interactive ? "auto" : "none", cursor: interactive && onDrag ? "grab" : undefined }}
            onPointerDown={interactive ? (e) => beginDrag(e, rect, span.region) : undefined}
            onKeyDown={interactive ? (e) => nudge(e, rect, span.region) : undefined}
          >
            {hasBg && style.background ? (
              <rect
                data-name-part="box"
                x={rect.x}
                y={rect.y}
                width={rect.w}
                height={rect.h}
                rx={radius}
                ry={radius}
                fill={style.background}
              />
            ) : null}
            {hasLine ? (
              <rect
                data-name-part="bar"
                x={rect.x}
                y={rect.y}
                width={Math.max(1, metrics.lineW)}
                height={rect.h}
                fill={style.accent}
              />
            ) : null}
            <text
              x={textX}
              y={rect.y + metrics.nameCyRel}
              dominantBaseline="central"
              fontFamily={style.fontFamily}
              fontSize={layout.size * emScale}
              fill={style.color}
              filter={!hasBg ? `url(#${shadowId})` : undefined}
              style={{ whiteSpace: "pre" }}
            >
              {cleanName}
            </text>
            {cleanRole ? (
              <text
                x={textX}
                y={rect.y + metrics.roleCyRel}
                dominantBaseline="central"
                fontFamily={style.fontFamily}
                fontSize={layout.roleSize * emScale}
                fill={style.color}
                fillOpacity={ROLE_OPACITY}
                filter={!hasBg ? `url(#${shadowId})` : undefined}
                style={{ whiteSpace: "pre" }}
              >
                {cleanRole}
              </text>
            ) : null}
            {selected ? (
              <rect
                x={rect.x - 2}
                y={rect.y - 2}
                width={rect.w + 4}
                height={rect.h + 4}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={3}
                strokeDasharray="8 6"
              />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
