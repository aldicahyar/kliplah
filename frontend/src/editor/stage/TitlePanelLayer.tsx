import {
  TITLE_PANEL_LOOKS,
  TORN_POINTS,
  edgeDepthPx,
  type PanelLayout,
  type PanelRow,
  type TitlePanelStyle,
} from "../../lib/titlePanel";
import { REFERENCE_HEIGHT, roundHalfUp, type OutputCanvas } from "../canvas";
import { fontMetrics, textWidth } from "../captionLayout";

export interface TitlePanelLayerProps {
  layout: PanelLayout;
  panel: TitlePanelStyle;
  markRanges: ReadonlyArray<readonly [number, number]>;
  canvas: OutputCanvas;
}

const TAG_ANGLES_CSS = [-2.0, 1.2] as const;
const TAG_PAD_X_RATIO = 0.14;
const TAG_HEIGHT_RATIO = 0.9;
const HIGHLIGHT_PAD_X_RATIO = 0.08;
const HIGHLIGHT_HEIGHT_RATIO = 0.92;

interface TextRun {
  key: number;
  text: string;
  marked: boolean;
}

function noSpaceLength(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/.test(ch)) count += 1;
  }
  return count;
}

function noSpaceToIndex(text: string, target: number): number {
  const chars = Array.from(text);
  let seen = 0;
  for (let i = 0; i < chars.length; i += 1) {
    if (!/\s/.test(chars[i])) {
      if (seen === target) return i;
      seen += 1;
    }
  }
  return chars.length;
}

function rowMarkRanges(
  row: PanelRow,
  markRanges: ReadonlyArray<readonly [number, number]>,
): Array<[number, number]> {
  const len = noSpaceLength(row.text);
  const out: Array<[number, number]> = [];
  for (const [start, end] of markRanges) {
    const lo = Math.max(0, start - row.firstChar);
    const hi = Math.min(len, end - row.firstChar);
    if (hi > lo) out.push([lo, hi]);
  }
  return out;
}

function splitRuns(text: string, ranges: ReadonlyArray<readonly [number, number]>): TextRun[] {
  const runs: TextRun[] = [];
  let letter = 0;
  Array.from(text).forEach((ch, idx) => {
    const isSpace = /\s/.test(ch);
    const last = runs[runs.length - 1];
    const marked = isSpace
      ? (last?.marked ?? false)
      : ranges.some(([lo, hi]) => letter >= lo && letter < hi);
    if (!isSpace) letter += 1;
    if (last && last.marked === marked) last.text += ch;
    else runs.push({ key: idx, text: ch, marked });
  });
  return runs;
}

function backgroundPath(edge: string, w: number, h: number, depth: number): string | null {
  if (edge === "torn") {
    const pts = [...TORN_POINTS]
      .reverse()
      .map(([xf, yf]) => `${Math.round(xf * w)} ${Math.round(h + yf * depth)}`)
      .join(" ");
    return `M 0 0 L ${w} 0 ${pts} Z`;
  }
  if (edge === "slanted") {
    return `M 0 0 L ${w} 0 L ${w} ${h} L 0 ${h + depth} Z`;
  }
  return null;
}

function sliceByCodePoints(text: string, start: number, end: number): string {
  return Array.from(text).slice(start, end).join("");
}

/** SVG title panel matching `backend/app/pipeline/ass_title_panel.py` in full-canvas coordinates. */
export function TitlePanelLayer({ layout, panel, markRanges, canvas }: TitlePanelLayerProps) {
  const look = TITLE_PANEL_LOOKS.get(panel.look);
  const edge = look?.edge ?? "straight";
  const w = canvas.width;
  const h = layout.height;
  const depth = edgeDepthPx(edge, canvas);
  const emScale = fontMetrics(panel.fontFamily).ass_em_scale;
  const fontSize = layout.size * emScale;
  const bgPath = backgroundPath(edge, w, h, depth);

  const lineH = Math.max(4, Math.round((16 * canvas.height) / REFERENCE_HEIGHT));
  const dblTotal = Math.max(6, Math.round((17 * canvas.height) / REFERENCE_HEIGHT));
  const dblBar = Math.max(2, Math.round(dblTotal * 0.28));

  return (
    <svg
      data-testid="title-panel-layer"
      data-panel-look={panel.look}
      data-panel-height={h}
      viewBox={`0 0 ${w} ${canvas.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 1 }}
    >
      {bgPath ? (
        <path d={bgPath} fill={panel.background} />
      ) : (
        <rect x={0} y={0} width={w} height={h} fill={panel.background} />
      )}
      {edge === "accent_line" ? (
        <rect data-panel-part="accent-line" x={0} y={h - lineH} width={w} height={lineH} fill={panel.accent} />
      ) : null}
      {edge === "double_line" ? (
        <>
          <rect data-panel-part="double-line" x={0} y={h - dblTotal} width={w} height={dblBar} fill={panel.color} />
          <rect data-panel-part="double-line" x={0} y={h - dblBar} width={w} height={dblBar} fill={panel.color} />
        </>
      ) : null}

      {layout.rows.map((row, idx) => {
        const cx = w / 2;
        const cy = roundHalfUp(row.centerY);
        const angle = edge === "tags" ? TAG_ANGLES_CSS[idx % 2] : 0;
        const transform = angle !== 0 ? `rotate(${angle} ${cx} ${cy})` : undefined;
        const rowRanges = markRanges.length > 0 ? rowMarkRanges(row, markRanges) : [];
        const baseFill = edge !== "highlight" && edge !== "band" && edge !== "tags" && row.accent ? panel.accent : panel.color;
        const markFill = edge === "band" || edge === "tags" ? look?.mark ?? null : panel.accent;
        const runs = edge !== "highlight" && rowRanges.length > 0 && markFill ? splitRuns(row.text, rowRanges) : null;

        const hlRanges =
          edge === "highlight"
            ? markRanges.length > 0
              ? rowRanges
              : row.accent
                ? [[0, noSpaceLength(row.text)] as const]
                : []
            : [];
        const rowW = edge === "highlight" ? textWidth(row.text, panel.fontFamily, layout.size) : 0;
        const hlLeft = w / 2 - rowW / 2;
        const hlPadX = Math.round(layout.size * HIGHLIGHT_PAD_X_RATIO);
        const hlH = Math.max(2, Math.round(layout.rowStep * HIGHLIGHT_HEIGHT_RATIO));

        const tagPadX = Math.round(layout.size * TAG_PAD_X_RATIO);
        const tagW =
          edge === "tags"
            ? Math.min(w, Math.max(2, Math.round(textWidth(row.text, panel.fontFamily, layout.size) + 2 * tagPadX)))
            : 0;
        const tagH = Math.max(2, Math.round(layout.rowStep * TAG_HEIGHT_RATIO));
        const bandTop = Math.round(row.centerY - layout.rowStep / 2);

        return (
          <g key={row.firstChar}>
            {edge === "band" && row.accent ? (
              <rect data-panel-part="band" x={0} y={bandTop} width={w} height={Math.max(2, h - bandTop)} fill={panel.accent} />
            ) : null}
            {edge === "tags" ? (
              <rect
                data-panel-part="tag"
                x={cx - tagW / 2}
                y={cy - tagH / 2}
                width={tagW}
                height={tagH}
                fill={row.accent ? panel.accent : "#FFFFFF"}
                transform={transform}
              />
            ) : null}
            {hlRanges.map(([lo, hi]) => {
              const sIdx = noSpaceToIndex(row.text, lo);
              const eIdx = noSpaceToIndex(row.text, hi);
              const x0 = hlLeft + textWidth(sliceByCodePoints(row.text, 0, sIdx), panel.fontFamily, layout.size) - hlPadX;
              const x1 = hlLeft + textWidth(sliceByCodePoints(row.text, 0, eIdx), panel.fontFamily, layout.size) + hlPadX;
              return (
                <rect
                  key={`${lo}-${hi}`}
                  data-panel-part="highlight"
                  x={x0}
                  y={cy - hlH / 2}
                  width={Math.max(2, Math.round(x1 - x0))}
                  height={hlH}
                  fill={panel.accent}
                />
              );
            })}
            <text
              x={cx}
              y={cy}
              textAnchor="middle"
              dominantBaseline="central"
              fontFamily={panel.fontFamily}
              fontSize={fontSize}
              fontWeight={400}
              fill={baseFill}
              transform={transform}
              style={{ whiteSpace: "pre" }}
            >
              {runs
                ? runs.map((run) =>
                    run.marked && markFill ? (
                      <tspan key={run.key} data-marked="true" fill={markFill}>
                        {run.text}
                      </tspan>
                    ) : (
                      <tspan key={run.key}>{run.text}</tspan>
                    ),
                  )
                : row.text}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
