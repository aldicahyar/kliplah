import type { CSSProperties } from "react";
import type { PreviewBoxStyle, PreviewShadowStyle } from "../../lib/clipPreview";
import {
  CAPTION_MAX_WIDTH,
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
  originalRows,
  widestActiveRow,
  type Emphasis,
  type PlacedWord,
} from "../emphasis";
import { CANVAS_CENTER_X_PX, CANVAS_HEIGHT_PX, ORIGINAL_FONT_SCALE, textBoxRects } from "../textBox";
import { stateAt } from "../textAnimation";
import { animStyle, type AnimatedCaptionProps } from "./AnimatedCaption";
import { TextBoxLayer } from "./TextBoxLayer";
import { TextShadow } from "./TextShadow";

export interface EmphasisCaptionProps extends Omit<AnimatedCaptionProps, "boxed"> {
  emphasis: Emphasis;
  shadow: PreviewShadowStyle | null;
}

const cqh = (px: number) => (px / CANVAS_HEIGHT_PX) * 100;

/** Row and position of the word at `flatIndex`, counted in reading order. */
function locateWord(rows: string[][], flatIndex: number): { row: number; index: number } | null {
  let index = flatIndex;
  for (let row = 0; row < rows.length; row += 1) {
    if (index < rows[row].length) return index < 0 ? null : { row, index };
    index -= rows[row].length;
  }
  return null;
}

/** Center of a word inside the caption block, whose text rows start `topPx` below its top. */
function wordCenter(word: PlacedWord, topPx: number): Pick<CSSProperties, "left" | "top"> {
  return {
    left: `calc(50% + ${cqh(word.cx - CANVAS_CENTER_X_PX).toFixed(4)}cqh)`,
    top: `${cqh(topPx + word.cy).toFixed(4)}cqh`,
  };
}

function HighlightBoxLayer({
  word,
  box,
  family,
  size,
  topPx,
}: {
  word: PlacedWord;
  box: PreviewBoxStyle;
  family: string;
  size: number;
  topPx: number;
}) {
  const row = { text: word.text, size: size * word.scale, centerY: word.cy };
  const rects = textBoxRects([row], family, box.padding, "text", word.cx);
  return <TextBoxLayer rects={rects} box={box} local style={wordCenter(word, topPx)} />;
}

/** Style of the spoken word; it grows by font size, as in the render, so its outline keeps its width. */
function activeWordStyle(highlightColor: string, box: PreviewBoxStyle): CSSProperties {
  return {
    color: highlightColor,
    zIndex: 1,
    // On a highlight box the word has no outline, like text on a filled line box.
    ...(box.enabled ? { textShadow: "none" } : {}),
  };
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
  shadow,
}: EmphasisCaptionProps) {
  const { fontFamily, size } = style;
  const norm = normalizeLine(line, {
    uppercase: style.uppercase,
    languageMode: style.languageMode,
    language,
  });
  const animation = norm.animation ?? clipAnimation;
  const words: TimedWord[] = effectiveWords(norm, language);
  const glue = glueForLanguage(language);
  const rows = balanceBreakLines(words.map((w) => w.text), fontFamily, size, CAPTION_MAX_WIDTH, glue);
  const intervals = words.map((_, i) => activeInterval(words, i, norm.start, norm.end));
  const activeIdx = intervals.findIndex(([start, end]) => outTime >= start && outTime < end);
  // Measured from the top of the first text row, so the block does not need to know its place on the canvas.
  const placed = activeWordLayout(
    rows, fontFamily, size, "top", 0, glue, locateWord(rows, activeIdx), emphasis.scale,
  ).flat();

  const lineHeightPx = lineHeight(fontFamily, size);
  const original = originalRows(norm.original, fontFamily, size);
  const originalHeightPx = original.rows.length * original.lineHeightPx;
  const widthPx = Math.max(
    0,
    ...rows.map((row) => widestActiveRow(row, fontFamily, size, glue, emphasis.scale)),
  );
  const activeMotion = (): CSSProperties => {
    if (reducedMotion || animation.mode !== "active") return {};
    const [start, end] = intervals[activeIdx];
    return animStyle(stateAt("active", animation.type, outTime - start, { gap: end - start }));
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
      {activeIdx >= 0 ? (
        <HighlightBoxLayer
          word={placed[activeIdx]}
          box={emphasis.box}
          family={fontFamily}
          size={size}
          topPx={originalHeightPx}
        />
      ) : null}
      <TextShadow shadow={shadow} block>
        {original.rows.length > 0 ? (
          <div
            className="editor-caption-original"
            style={{
              position: "absolute",
              left: "50%",
              top: 0,
              transform: "translateX(-50%)",
              fontSize: `${ORIGINAL_FONT_SCALE}em`,
              lineHeight: `${cqh(original.lineHeightPx)}cqh`,
            }}
          >
            {original.rows.map((text, i) => (
              <div key={i}>{text}</div>
            ))}
          </div>
        ) : null}
        {placed.map((word, i) => (
          <span
            key={i}
            data-word-index={i}
            style={{
              position: "absolute",
              ...wordCenter(word, originalHeightPx),
              transform: "translate(-50%, -50%)",
              fontSize: `${word.scale}em`,
              ...(i === activeIdx ? activeWordStyle(style.highlightColor, emphasis.box) : {}),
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
      </TextShadow>
    </div>
  );
}
