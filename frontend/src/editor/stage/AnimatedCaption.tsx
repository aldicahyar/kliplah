import { Fragment, type CSSProperties, type ReactNode } from "react";
import type { CaptionAnimation, SubtitleLine } from "../../api/clips";
import type { SubtitleMode } from "../../lib/clipPreview";
import { useOutputCanvas } from "../CanvasContext";
import { DEFAULT_CANVAS, captionMaxWidth } from "../canvas";
import {
  balanceBreakLines,
  breakLines,
  effectiveWords,
  glueForLanguage,
  lineHeight,
  normalizeLine,
} from "../captionLayout";
import { type AnimState, fitInOut, splitTyped, stateAt, typedCharCount } from "../textAnimation";
import { OriginalCaption } from "./OriginalCaption";

const DEFAULT_CQH_PER_PX = 100 / DEFAULT_CANVAS.height;

export function animStyle(
  state: AnimState,
  cqhPerPx = DEFAULT_CQH_PER_PX,
): CSSProperties {
  const transforms: string[] = [];
  const style: CSSProperties & { "--anim-scale"?: string } = {};
  if (Math.abs(state.dx) > 1e-4 || Math.abs(state.dy) > 1e-4) {
    transforms.push(
      `translate(${(state.dx * cqhPerPx).toFixed(4)}cqh, ${(state.dy * cqhPerPx).toFixed(4)}cqh)`,
    );
  }
  if (Math.abs(state.scale - 1) > 1e-4) {
    const scaleStr = state.scale.toFixed(4);
    transforms.push(`scale(${scaleStr})`);
    style["--anim-scale"] = scaleStr;
  }
  if (Math.abs(state.rotate) > 1e-3) {
    transforms.push(`rotate(${(-state.rotate).toFixed(3)}deg)`);
  }
  if (transforms.length > 0) {
    style.transform = transforms.join(" ");
  }
  if (state.opacity < 1 - 1e-4) {
    style.opacity = Number(state.opacity.toFixed(4));
  }
  if (state.blur > 0.05) {
    style.filter = `blur(${(state.blur * cqhPerPx).toFixed(4)}cqh)`;
  }
  return style;
}

export function inOutAnimState(
  inType: string,
  outType: string,
  elapsed: number,
  total: number,
  chars: number,
  reducedMotion: boolean,
): AnimState {
  if (reducedMotion || (inType === "none" && outType === "none") || total <= 0) {
    return {
      scale: 1,
      dx: 0,
      dy: 0,
      rotate: 0,
      opacity: 1,
      blur: 0,
      chars: null,
      sweep: null,
    };
  }
  const [dIn, dOut] = fitInOut(total, inType, outType, chars);
  if (inType !== "none" && dIn > 0 && elapsed < dIn) {
    return stateAt("in", inType, elapsed, { chars, gap: dIn });
  }
  if (outType !== "none" && dOut > 0 && elapsed > total - dOut) {
    return stateAt("out", outType, elapsed - (total - dOut), { gap: dOut });
  }
  return {
    scale: 1,
    dx: 0,
    dy: 0,
    rotate: 0,
    opacity: 1,
    blur: 0,
    chars: null,
    sweep: null,
  };
}

export interface AnimatedCaptionProps {
  line: SubtitleLine;
  clipAnimation: CaptionAnimation;
  outTime: number;
  style: {
    fontFamily: string;
    size: number;
    color: string;
    highlightColor: string;
    mode: SubtitleMode;
    uppercase: boolean;
    languageMode: "target" | "bilingual" | "original";
  };
  language: string | null;
  reducedMotion: boolean;
  /** When true, wraps rows with the shared balanced wrapper to match the vector box layer. */
  boxed?: boolean;
}

export function AnimatedCaption({
  line,
  clipAnimation,
  outTime,
  style,
  language,
  reducedMotion,
  boxed = false,
}: AnimatedCaptionProps) {
  const outputCanvas = useOutputCanvas();
  const cqhPerPx = 100 / outputCanvas.height;
  const maxWidth = captionMaxWidth(outputCanvas);
  const norm = normalizeLine(line, {
    uppercase: style.uppercase,
    languageMode: style.languageMode,
    language,
  });
  const effAnim = norm.animation ?? clipAnimation;
  const words = effectiveWords(norm, language);
  const glue = glueForLanguage(language);
  const isHighlightWord = style.mode === "highlight_word";
  const mainLhCqh = lineHeight(style.fontFamily, style.size) * cqhPerPx;

  const originalNode = norm.original ? (
    <OriginalCaption
      text={norm.original}
      fontFamily={style.fontFamily}
      captionSize={style.size}
      boxed={boxed}
      animated={effAnim.mode !== "none"}
    />
  ) : null;

  const boxedRowStyle: CSSProperties = {
    lineHeight: `${mainLhCqh}cqh`,
    height: `${mainLhCqh}cqh`,
    whiteSpace: "nowrap",
  };

  if (effAnim.mode === "none") {
    // The render colors a static caption only by exact word times (`norm.words`), never by the evenly
    // spread times that `effectiveWords` makes up for translated lines and the other language modes.
    if (!isHighlightWord || norm.edited || norm.words.length === 0) {
      if (boxed && words.length > 0) {
        const balancedRows = balanceBreakLines(
          words.map((w) => w.text),
          style.fontFamily,
          style.size,
          maxWidth,
          glue,
        );
        return (
          <>
            {originalNode}
            {balancedRows.map((row, rowIdx) => (
              <div key={rowIdx} data-boxed-row={rowIdx} style={boxedRowStyle}>
                {row.join(glue)}
              </div>
            ))}
          </>
        );
      }
      return (
        <>
          {originalNode}
          {norm.text}
        </>
      );
    }
    if (boxed) {
      const balancedRows = balanceBreakLines(
        words.map((w) => w.text),
        style.fontFamily,
        style.size,
        maxWidth,
        glue,
      );
      let flatIdx = 0;
      return (
        <>
          {originalNode}
          {balancedRows.map((row, rowIdx) => (
            <div key={rowIdx} data-boxed-row={rowIdx} style={boxedRowStyle}>
              {row.map((wordText, colIdx) => {
                const i = flatIdx;
                flatIdx += 1;
                const w = words[i];
                const wEnd = i + 1 < words.length ? words[i + 1].start : norm.end;
                const isSpoken = outTime >= w.start && outTime < wEnd;
                return (
                  <Fragment key={i}>
                    {colIdx > 0 ? glue : null}
                    <span
                      data-word-index={i}
                      style={{
                        display: "inline-block",
                        color: isSpoken ? style.highlightColor : undefined,
                      }}
                    >
                      {wordText}
                    </span>
                  </Fragment>
                );
              })}
            </div>
          ))}
        </>
      );
    }
    return (
      <>
        {originalNode}
        {words.map((w, i) => {
          const wEnd = i + 1 < words.length ? words[i + 1].start : norm.end;
          const isSpoken = outTime >= w.start && outTime < wEnd;
          return (
            <Fragment key={i}>
              {i > 0 ? glue : null}
              <span
                data-word-index={i}
                style={{
                  display: "inline-block",
                  color: isSpoken ? style.highlightColor : undefined,
                }}
              >
                {w.text}
              </span>
            </Fragment>
          );
        })}
      </>
    );
  }

  if (words.length === 0) {
    return (
      <>
        {originalNode}
        {norm.text}
      </>
    );
  }

  const wordTexts = words.map((w) => w.text);
  const breaks: number[][] = boxed
    ? (() => {
        const balanced = balanceBreakLines(wordTexts, style.fontFamily, style.size, maxWidth, glue);
        const idxRows: number[][] = [];
        let cursor = 0;
        for (const r of balanced) {
          idxRows.push(r.map((_, offset) => cursor + offset));
          cursor += r.length;
        }
        return idxRows;
      })()
    : breakLines(wordTexts, style.fontFamily, style.size, maxWidth, glue);

  const activeSpokenIdx = words.findIndex((w, i) => {
    const wEnd = i + 1 < words.length ? words[i + 1].start : norm.end;
    return outTime >= w.start && outTime < wEnd;
  });

  const renderRowWords = (row: number[]) =>
    row.map((wordIdx, posInRow) => {
      const w = words[wordIdx];
      const wEnd = wordIdx + 1 < words.length ? words[wordIdx + 1].start : norm.end;
      const gap = Math.max(0, wEnd - w.start);
      const isSpoken = wordIdx === activeSpokenIdx;

      let wordStyle: CSSProperties = {
        display: "inline-block",
        transformOrigin: "center",
      };
      let content: ReactNode = w.text;

      if (reducedMotion) {
        wordStyle.opacity = 1;
        if (isHighlightWord && isSpoken) {
          wordStyle.color = style.highlightColor;
        }
      } else if (effAnim.mode === "word") {
        if (outTime < w.start) {
          wordStyle.opacity = 0;
        } else {
          const st = stateAt("word", effAnim.type, outTime - w.start, {
            chars: typedCharCount(w.text),
            gap: effAnim.type === "typewriter" ? gap : undefined,
          });
          wordStyle = { ...wordStyle, ...animStyle(st, cqhPerPx) };
          if (st.chars !== null) {
            const [shown, hidden] = splitTyped(w.text, st.chars);
            content = (
              <>
                {shown}
                {hidden ? <span style={{ opacity: 0 }}>{hidden}</span> : null}
              </>
            );
          }
          if (isHighlightWord && isSpoken) {
            wordStyle.color = style.highlightColor;
          }
        }
      } else {
        if (effAnim.type === "sweep") {
          if (isSpoken) {
            const st = stateAt("active", "sweep", outTime - w.start, { gap });
            const pct = Math.round((st.sweep ?? 0) * 100);
            wordStyle.position = "relative";
            content = (
              <>
                {w.text}
                <span
                  className="editor-sweep-fill"
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    inset: 0,
                    color: style.highlightColor,
                    textShadow: "none",
                    pointerEvents: "none",
                    clipPath: `inset(0 ${100 - pct}% 0 0)`,
                  }}
                >
                  {w.text}
                </span>
              </>
            );
          }
        } else if (effAnim.type === "dim") {
          if (isSpoken) {
            wordStyle.opacity = 1;
            if (isHighlightWord) {
              wordStyle.color = style.highlightColor;
            }
          } else if (activeSpokenIdx !== -1) {
            wordStyle.opacity = 0.45;
          }
        } else {
          if (isSpoken) {
            const st = stateAt("active", effAnim.type, outTime - w.start, { gap });
            wordStyle = { ...wordStyle, ...animStyle(st, cqhPerPx) };
            if (isHighlightWord) {
              wordStyle.color = style.highlightColor;
            }
          }
        }
      }

      return (
        <Fragment key={wordIdx}>
          {posInRow > 0 ? glue : null}
          <span data-word-index={wordIdx} style={wordStyle}>
            {content}
          </span>
        </Fragment>
      );
    });

  if (boxed) {
    return (
      <>
        {originalNode}
        {breaks.map((row, rowIdx) => (
          <div key={rowIdx} data-boxed-row={rowIdx} style={boxedRowStyle}>
            {renderRowWords(row)}
          </div>
        ))}
      </>
    );
  }

  return (
    <>
      {originalNode}
      {breaks.map((row, rowIdx) => (
        <Fragment key={rowIdx}>
          {rowIdx > 0 ? <br /> : null}
          {renderRowWords(row)}
        </Fragment>
      ))}
    </>
  );
}
