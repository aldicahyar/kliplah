import { useMemo, type CSSProperties } from "react";
import type { SubtitleLine } from "../../api/clips";
import type { EffectivePreviewStyle, PreviewBoxStyle } from "../../lib/clipPreview";
import { glueForLanguage, normalizeLine } from "../captionLayout";
import { originalRowRects, originalRows, widenRowRects, type Emphasis } from "../emphasis";
import {
  CANVAS_HEIGHT_PX,
  CANVAS_WIDTH_PX,
  boxSvgPath,
  boxedWrappedRows,
  subtitleBoxLayout,
  unionBounds,
  type BoxRect,
} from "../textBox";

export interface StageSubtitleBoxInfo {
  rects: BoxRect[];
  topPct: number;
}

/**
 * Shared subtitle box geometry and exact top-% anchor for both EditorStage and ClipSourcePlayer.
 * Captions with an emphasized word need the anchor too, so they get a result without rects when the line has no box.
 */
export function resolveStageSubtitleBox(
  line: SubtitleLine,
  preview: EffectivePreviewStyle,
  languageMode: "target" | "bilingual" | "original",
  language: string | null,
  emphasis: Emphasis | null = null,
): StageSubtitleBoxInfo | null {
  const { subtitle, fontFamily } = preview;
  if (!subtitle.box.enabled && !emphasis) return null;
  const norm = normalizeLine(line, {
    uppercase: subtitle.uppercase,
    languageMode,
    language,
  });
  const glue = glueForLanguage(language);
  const rows = boxedWrappedRows(norm.text, fontFamily, subtitle.assSize, language);
  const rowsText = rows.map((r) => r.join(glue));
  if (rowsText.length === 0 && !norm.original) return null;
  const layout = subtitleBoxLayout(
    rowsText,
    norm.original,
    fontFamily,
    subtitle.assSize,
    subtitle.anchor,
    subtitle.offsetY,
    subtitle.box,
  );
  const original = originalRows(emphasis ? norm.original : null, fontFamily, subtitle.assSize);
  const extraOriginalPx = Math.max(0, original.rows.length - 1) * original.lineHeightPx;
  const origHeight = norm.original ? layout.origLineHeightPx : 0;
  const mainCount = rowsText.length;
  const topPx =
    mainCount > 0
      ? layout.blockCenterY - (mainCount * layout.lineHeightPx) / 2 - origHeight
      : layout.blockCenterY - origHeight / 2;
  let { rects } = layout;
  if (emphasis && subtitle.box.width === "full") {
    rects = rects.map((r) => ({ ...r, y: r.y - extraOriginalPx, h: r.h + extraOriginalPx }));
  } else if (emphasis && subtitle.box.enabled) {
    const firstRow = rects.length - mainCount;
    rects = [
      ...rects
        .slice(0, firstRow)
        .flatMap((r) => originalRowRects(r, original, fontFamily, subtitle.box.padding)),
      ...widenRowRects(
        rects.slice(firstRow), rows, fontFamily, subtitle.assSize, glue, emphasis.scale, subtitle.box.padding,
      ),
    ];
  }
  return {
    rects,
    topPct: ((topPx - extraOriginalPx) / CANVAS_HEIGHT_PX) * 100,
  };
}

export interface TextBoxLayerProps {
  rects: BoxRect[];
  box: PreviewBoxStyle;
  /** When true, sizes and centers the SVG inside an animated/rotated text wrapper using cqh units. */
  local?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function TextBoxLayer({
  rects,
  box,
  local = false,
  className,
  style,
}: TextBoxLayerProps) {
  const geom = useMemo(() => {
    if (!box.enabled || rects.length === 0) return null;
    const bounds = unionBounds(rects);
    const d = boxSvgPath(rects, box.radius, box.filled, box.outlineWidth);
    return d ? { bounds, d } : null;
  }, [box.enabled, box.radius, box.filled, box.outlineWidth, rects]);

  if (!geom) return null;
  const cls = className ? `editor-text-box-layer ${className}` : "editor-text-box-layer";

  if (local) {
    return (
      <svg
        viewBox={`0 0 ${geom.bounds.w} ${geom.bounds.h}`}
        className={cls}
        aria-hidden="true"
        preserveAspectRatio="none"
        style={{
          position: "absolute",
          left: "50%",
          top: "50%",
          width: `${(geom.bounds.w / CANVAS_HEIGHT_PX) * 100}cqh`,
          height: `${(geom.bounds.h / CANVAS_HEIGHT_PX) * 100}cqh`,
          transform: "translate(-50%, -50%)",
          pointerEvents: "none",
          overflow: "visible",
          zIndex: 0,
          ...style,
        }}
      >
        <path
          d={geom.d}
          fill={box.color}
          fillOpacity={box.opacity}
          fillRule="nonzero"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${CANVAS_WIDTH_PX} ${CANVAS_HEIGHT_PX}`}
      width="100%"
      height="100%"
      preserveAspectRatio="none"
      className={cls}
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        overflow: "visible",
        ...style,
      }}
    >
      <g transform={`translate(${geom.bounds.x} ${geom.bounds.y})`}>
        <path
          d={geom.d}
          fill={box.color}
          fillOpacity={box.opacity}
          fillRule="nonzero"
        />
      </g>
    </svg>
  );
}
