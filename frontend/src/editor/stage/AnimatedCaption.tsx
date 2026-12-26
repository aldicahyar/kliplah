import { Fragment, type CSSProperties, type ReactNode } from "react";
import type { CaptionAnimation, SubtitleLine } from "../../api/clips";
import {
  CAPTION_MAX_WIDTH,
  balanceBreakLines,
  breakLines,
  effectiveWords,
  glueForLanguage,
  lineHeight,
  normalizeLine,
} from "../captionLayout";
import { CANVAS_HEIGHT_PX, ORIGINAL_FONT_SCALE, originalRows } from "../textBox";
import { type AnimState, fitInOut, stateAt } from "../textAnimation";

const DEFAULT_CQH_PER_PX = 100 / 1920;

export function animStyle(
  state: AnimState,
  cqhPerPx = DEFAULT_CQH_PER_PX,
): CSSProperties {
  const transforms: string[] = [];
  if (Math.abs(state.dx) > 1e-4 || Math.abs(state.dy) > 1e-4) {
    transforms.push(
      `translate(${(state.dx * cqhPerPx).toFixed(4)}cqh, ${(state.dy * cqhPerPx).toFixed(4)}cqh)`,
    );
  }
  if (Math.abs(state.scale - 1) > 1e-4) {
    transforms.push(`scale(${state.scale.toFixed(4)})`);
  }
  if (Math.abs(state.rotate) > 1e-3) {
    transforms.push(`rotate(${(-state.rotate).toFixed(3)}deg)`);
  }
  const style: CSSProperties = {};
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
    mode: "line" | "highlight_word";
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
  const norm = normalizeLine(line, {
    uppercase: style.uppercase,
    languageMode: style.languageMode,
    language,
  });
  const effAnim = norm.animation ?? clipAnimation;
  const words = effectiveWords(norm, language);
  const glue = glueForLanguage(language);
  const isHighlightWord = style.mode === "highlight_word";
  const mainLhCqh = (lineHeight(style.fontFamily, style.size) / CANVAS_HEIGHT_PX) * 100;

  let originalNode: ReactNode = null;
  if (norm.original && boxed) {
    const original = originalRows(norm.original, style.fontFamily, style.size);
    const rowHeight = `${(original.lineHeightPx / CANVAS_HEIGHT_PX) * 100}cqh`;
    originalNode = (
      <div
        className="editor-caption-original"
        style={{ fontSize: `${ORIGINAL_FONT_SCALE}em`, lineHeight: rowHeight, opacity: 1, marginBottom: 0, whiteSpace: "nowrap" }}
      >
        {original.rows.map((text, i) => (
          <div key={i} style={{ height: rowHeight }}>
            {text}
          </div>
        ))}
      </div>
    );
  } else if (norm.original) {
    originalNode = (
      <div
        className="editor-caption-original"
        style={{ fontSize: "0.72em", lineHeight: 1.2, opacity: 0.9, marginBottom: "0.2em" }}
      >
        {norm.original}
      </div>
    );
  }

  const boxedRowStyle: CSSProperties = {
    lineHeight: `${mainLhCqh}cqh`,
    height: `${mainLhCqh}cqh`,
    whiteSpace: "nowrap",
  };

  if (effAnim.mode === "none") {
    if (!isHighlightWord || norm.edited || words.length === 0) {
      if (boxed && words.length > 0) {
        const balancedRows = balanceBreakLines(
          words.map((w) => w.text),
          style.fontFamily,
          style.size,
          CAPTION_MAX_WIDTH,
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
        CAPTION_MAX_WIDTH,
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
        const balanced = balanceBreakLines(wordTexts, style.fontFamily, style.size, CAPTION_MAX_WIDTH, glue);
        const idxRows: number[][] = [];
        let cursor = 0;
        for (const r of balanced) {
          idxRows.push(r.map((_, offset) => cursor + offset));
          cursor += r.length;
        }
        return idxRows;
      })()
    : breakLines(wordTexts, style.fontFamily, style.size, CAPTION_MAX_WIDTH, glue);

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
            chars: w.text.length,
            gap: effAnim.type === "typewriter" ? gap : undefined,
          });
          wordStyle = { ...wordStyle, ...animStyle(st) };
          if (st.chars !== null) {
            const shown = w.text.slice(0, st.chars);
            const hidden = w.text.slice(st.chars);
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
            wordStyle = { ...wordStyle, ...animStyle(st) };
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
