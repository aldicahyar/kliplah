import type { CSSProperties } from "react";
import type { PreviewBoxStyle, TextEffectStyle } from "../../lib/clipPreview";
import { useOutputCanvas } from "../CanvasContext";
import { captionMaxWidth, type OutputCanvas } from "../canvas";
import {
  balanceBreakLines,
  effectiveWords,
  glueForLanguage,
  lineHeight,
  normalizeLine,
  type TimedWord,
} from "../captionLayout";
import {
  activeInterval,
  activeWordLayout,
  highlightBoxRects,
  widestActiveRow,
  type Emphasis,
  type PlacedWord,
} from "../emphasis";
import { originalRows, rowCenterYs } from "../textBox";
import { stateAt } from "../textAnimation";
import { animStyle, type AnimatedCaptionProps } from "./AnimatedCaption";
import { PlacedOriginal } from "./PlacedOriginal";
import { emphasizedWordStyle, pxToCqh, wordCenter, wordFontStyle } from "./placedWordStyle";
import { TextBoxLayer } from "./TextBoxLayer";
import { TextEffects } from "./TextEffects";

export interface EmphasisCaptionProps extends Omit<AnimatedCaptionProps, "boxed"> {
  emphasis: Emphasis;
  effects: TextEffectStyle | null;
}

/** Row and position of the word at `flatIndex`, counted in reading order. */
function locateWord(rows: string[][], flatIndex: number): { row: number; index: number } | null {
  let index = flatIndex;
  for (let row = 0; row < rows.length; row += 1) {
    if (index < rows[row].length) return index < 0 ? null : { row, index };
    index -= rows[row].length;
  }
  return null;
}

function HighlightBoxLayer({
  word,
  box,
  family,
  size,
  rowY,
  topPx,
  outputCanvas,
}: {
  word: PlacedWord;
  box: PreviewBoxStyle;
  family: string;
  size: number;
  rowY: number;
  topPx: number;
  outputCanvas: OutputCanvas;
}) {
  const rects = highlightBoxRects(word, family, size, rowY, box.padding, outputCanvas);
  return (
    <TextBoxLayer
      rects={rects}
      box={box}
      local
      style={wordCenter({ ...word, cy: rowY }, topPx, outputCanvas)}
    />
  );
}

/** Caption whose spoken word is larger or sits on a box; mirrors `ass_emphasis.py`. */
export function EmphasisCaption({
  line,
  clipAnimation,
  outTime,
  style,
  language,
  reducedMotion,
  emphasis,
  effects,
}: EmphasisCaptionProps) {
  const outputCanvas = useOutputCanvas();
  const cqh = (px: number) => pxToCqh(px, outputCanvas);
  const cqhPerPx = 100 / outputCanvas.height;
  const { fontFamily, size } = style;
  const norm = normalizeLine(line, {
    uppercase: style.uppercase,
    languageMode: style.languageMode,
    language,
  });
  const animation = norm.animation ?? clipAnimation;
  const words: TimedWord[] = effectiveWords(norm, language);
  const glue = glueForLanguage(language);
  const rows = balanceBreakLines(
    words.map((w) => w.text),
    fontFamily,
    size,
    captionMaxWidth(outputCanvas),
    glue,
  );
  const intervals = words.map((_, i) => activeInterval(words, i, norm.start, norm.end));
  const activeIdx = intervals.findIndex(([start, end]) => outTime >= start && outTime < end);
  const activePos = locateWord(rows, activeIdx);
  const rowYs = rowCenterYs(rows.length, fontFamily, size, "top", 0, outputCanvas);
  // Measured from the top of the first text row, so the block does not need to know its place on the canvas.
  const placed = activeWordLayout(
    rows, fontFamily, size, "top", 0, glue, activePos, emphasis.scale, emphasis.font, outputCanvas,
  ).flat();

  const lineHeightPx = lineHeight(fontFamily, size);
  const original = originalRows(norm.original, fontFamily, size, outputCanvas);
  const originalHeightPx = original.rows.length * original.lineHeightPx;
  const widthPx = Math.max(
    0,
    ...rows.map((row) =>
      widestActiveRow(row, fontFamily, size, glue, emphasis.scale, emphasis.font, outputCanvas),
    ),
  );
  const activeMotion = (): CSSProperties => {
    if (reducedMotion || animation.mode !== "active") return {};
    const [start, end] = intervals[activeIdx];
    return animStyle(stateAt("active", animation.type, outTime - start, { gap: end - start }), cqhPerPx);
  };

  return (
    <div
      data-emphasis-caption=""
      style={{
        position: "relative",
        width: `${cqh(widthPx).toFixed(4)}cqh`,
        height: `${cqh(originalHeightPx + rows.length * lineHeightPx).toFixed(4)}cqh`,
        margin: "0 auto",
        lineHeight: `${cqh(lineHeightPx)}cqh`,
        whiteSpace: "nowrap",
      }}
    >
      {activeIdx >= 0 && activePos ? (
        <HighlightBoxLayer
          word={placed[activeIdx]}
          box={emphasis.box}
          family={fontFamily}
          size={size}
          rowY={rowYs[activePos.row]}
          topPx={originalHeightPx}
          outputCanvas={outputCanvas}
        />
      ) : null}
      <TextEffects effects={effects} block>
        <PlacedOriginal original={original} />
        {placed.map((word, i) => (
          <span
            key={i}
            data-word-index={i}
            style={{
              position: "absolute",
              ...wordCenter(word, originalHeightPx, outputCanvas),
              transform: "translate(-50%, -50%)",
              ...wordFontStyle(word, outputCanvas),
              ...(i === activeIdx ? emphasizedWordStyle(style.highlightColor, emphasis.box.enabled) : {}),
            }}
          >
            {i === activeIdx ? (
              <span data-word-motion="" style={{ display: "block", ...activeMotion() }}>
                {word.text}
              </span>
            ) : (
              word.text
            )}
          </span>
        ))}
      </TextEffects>
    </div>
  );
}
