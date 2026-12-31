import type { CSSProperties, ReactNode } from "react";
import type { TextEffectStyle } from "../../lib/clipPreview";
import { useOutputCanvas } from "../CanvasContext";
import type { Keyword } from "../keyword/captionLook";
import { keywordBlock, keywordPhraseBoxes, keywordWordStarts, type KeywordPhrase } from "../keyword/keywordBlock";
import { unionBounds } from "../textBox";
import { splitTyped, stateAt, typedCharCount } from "../textAnimation";
import { animStyle, type AnimatedCaptionProps } from "./AnimatedCaption";
import { PlacedOriginal } from "./PlacedOriginal";
import { emphasizedWordStyle, pxToCqh, wordCenter, wordFontStyle } from "./placedWordStyle";
import { TextBoxLayer } from "./TextBoxLayer";
import { TextEffects } from "./TextEffects";

/** Rows are measured from the top of the block, which does not need to know its place on the canvas. */
const BLOCK_POSITION = { anchor: "top", offsetY: 0 };

export interface KeywordCaptionProps extends Omit<AnimatedCaptionProps, "boxed"> {
  keyword: Keyword;
  effects: TextEffectStyle | null;
}

function PhraseBox({ phrase, keyword, topPx }: { phrase: KeywordPhrase; keyword: Keyword; topPx: number }) {
  const outputCanvas = useOutputCanvas();
  const { x, y, w, h } = unionBounds(phrase.rects);
  return (
    <TextBoxLayer
      rects={phrase.rects}
      box={{ ...keyword.box, color: phrase.color }}
      local
      style={wordCenter({ cx: x + w / 2, cy: y + h / 2 }, topPx, outputCanvas)}
    />
  );
}

interface WordMotion {
  style: CSSProperties;
  content: ReactNode;
}

/** The word `elapsed` seconds after it appeared; `gapS` is the time until the next one. */
function wordMotion(text: string, type: string, elapsed: number, gapS: number, cqhPerPx: number): WordMotion {
  const state = stateAt("word", type, elapsed, {
    chars: typedCharCount(text),
    gap: type === "typewriter" ? gapS : undefined,
  });
  if (state.chars === null) return { style: animStyle(state, cqhPerPx), content: text };
  const [shown, hidden] = splitTyped(text, state.chars);
  return {
    style: animStyle(state, cqhPerPx),
    content: (
      <>
        {shown}
        {hidden ? <span style={{ opacity: 0 }}>{hidden}</span> : null}
      </>
    ),
  };
}

/** Caption with marked words; every word keeps one place for the whole line. Mirrors `ass_keyword.py`. */
export function KeywordCaption({
  line,
  clipAnimation,
  outTime,
  style,
  language,
  reducedMotion,
  keyword,
  effects,
}: KeywordCaptionProps) {
  const outputCanvas = useOutputCanvas();
  const block = keywordBlock(line, style, keyword, language, BLOCK_POSITION, outputCanvas);
  const { line: normalized, original, rows } = block;
  const topPx = original.rows.length * original.lineHeightPx;
  const heightPx = topPx + rows.reduce((total, row) => total + row.height, 0);
  const words = rows.flatMap((row) => row.words);
  const marked = new Set(block.marks);
  const animation = normalized.animation ?? clipAnimation;
  const animated = animation.mode === "word" && !reducedMotion;
  const starts = keywordWordStarts(normalized, words.length);
  const hasAppeared = (i: number) => !animated || outTime >= starts[i];

  const drawWord = (text: string, i: number): WordMotion => {
    if (!animated) return { style: {}, content: text };
    if (!hasAppeared(i)) return { style: { opacity: 0 }, content: text };
    const gapS = Math.max(0, (starts[i + 1] ?? normalized.end) - starts[i]);
    return wordMotion(text, animation.type, outTime - starts[i], gapS, 100 / outputCanvas.height);
  };

  return (
    <div
      data-keyword-caption=""
      style={{
        position: "relative",
        width: `${pxToCqh(Math.max(0, ...rows.map((row) => row.width)), outputCanvas).toFixed(4)}cqh`,
        height: `${pxToCqh(heightPx, outputCanvas).toFixed(4)}cqh`,
        margin: "0 auto",
        lineHeight: 1,
        whiteSpace: "nowrap",
      }}
    >
      {keywordPhraseBoxes(block, keyword).map((phrase) =>
        hasAppeared(phrase.first) ? (
          <PhraseBox key={phrase.first} phrase={phrase} keyword={keyword} topPx={topPx} />
        ) : null,
      )}
      <TextEffects effects={effects} block>
        <PlacedOriginal original={original} />
        {words.map((word, i) => {
          if (!word.text) return null;
          const motion = drawWord(word.text, i);
          return (
            <span
              key={i}
              data-word-index={i}
              data-keyword={marked.has(i) ? "" : undefined}
              style={{
                position: "absolute",
                ...wordCenter(word, topPx, outputCanvas),
                transform: "translate(-50%, -50%)",
                ...wordFontStyle(word, outputCanvas),
                ...(marked.has(i) ? emphasizedWordStyle(style.highlightColor, keyword.box.enabled) : {}),
              }}
            >
              <span data-word-motion="" style={{ display: "block", ...motion.style }}>
                {motion.content}
              </span>
            </span>
          );
        })}
      </TextEffects>
    </div>
  );
}
