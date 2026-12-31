import { useMemo, type CSSProperties } from "react";
import type { SubtitleLine } from "../../api/clips";
import type { PreviewBoxStyle } from "../../lib/clipPreview";
import { useOutputCanvas } from "../CanvasContext";
import { DEFAULT_CANVAS, captionMaxWidth, type OutputCanvas } from "../canvas";
import { glueForLanguage, normalizeLine } from "../captionLayout";
import { widenRowRects } from "../emphasis";
import type { CaptionLook } from "../keyword/captionLook";
import { keywordBlock, keywordLineBoxRects } from "../keyword/keywordBlock";
import {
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
 * Captions with emphasized words or keywords need the anchor too, so they get a result without rects when the line
 * has no box.
 */
export function resolveStageSubtitleBox(
  line: SubtitleLine,
  { preview, emphasis, keyword }: Pick<CaptionLook, "preview" | "emphasis" | "keyword">,
  languageMode: "target" | "bilingual" | "original",
  language: string | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): StageSubtitleBoxInfo | null {
  const { subtitle, fontFamily } = preview;
  if (keyword) {
    const text = { fontFamily, size: subtitle.assSize, uppercase: subtitle.uppercase, languageMode };
    const block = keywordBlock(line, text, keyword, language, subtitle, outputCanvas);
    return {
      rects: keywordLineBoxRects(block, subtitle.box, outputCanvas),
      topPct: (block.top / outputCanvas.height) * 100,
    };
  }
  if (!subtitle.box.enabled && !emphasis) return null;
  const norm = normalizeLine(line, {
    uppercase: subtitle.uppercase,
    languageMode,
    language,
  });
  const glue = glueForLanguage(language);
  const rows = boxedWrappedRows(
    norm.text,
    fontFamily,
    subtitle.assSize,
    language,
    captionMaxWidth(outputCanvas),
  );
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
    outputCanvas,
  );
  let { rects } = layout;
  // A full-width box already spans every row, however wide the active word grows.
  if (emphasis && subtitle.box.enabled && subtitle.box.width === "text") {
    const firstMainRow = rects.length - rowsText.length;
    rects = [
      ...rects.slice(0, firstMainRow),
      ...widenRowRects(
        rects.slice(firstMainRow),
        rows,
        fontFamily,
        subtitle.assSize,
        glue,
        emphasis.scale,
        subtitle.box.padding,
        emphasis.font,
        outputCanvas,
      ),
    ];
  }
  return { rects, topPct: (layout.topPx / outputCanvas.height) * 100 };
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
  const outputCanvas = useOutputCanvas();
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
          width: `${(geom.bounds.w / outputCanvas.height) * 100}cqh`,
          height: `${(geom.bounds.h / outputCanvas.height) * 100}cqh`,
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
      viewBox={`0 0 ${outputCanvas.width} ${outputCanvas.height}`}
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
