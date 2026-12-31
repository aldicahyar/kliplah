import type { CSSProperties, ReactNode } from "react";
import type { TextEffectStyle } from "../../lib/clipPreview";
import { useOutputCanvas } from "../CanvasContext";
import type { MarkedRanges } from "../keyword/titleMarks";
import { splitTyped } from "../textAnimation";
import { animStyle, inOutAnimState } from "./AnimatedCaption";
import { MarkedText } from "./MarkedText";
import { hasAnyTextEffect, textCopySpecs } from "./TextEffects";
import { shadowFilter } from "./textOverlayStyle";

export interface AnimatedTextOverlayProps {
  text: string;
  /** Words in the second color of a title. */
  marks: MarkedRanges | null;
  /** Letters counted by the typewriter animation (line breaks added by wrapping do not count). */
  charCount: number;
  inType: string;
  outType: string;
  elapsed: number;
  total: number;
  reducedMotion: boolean;
  innerBoxStyle: Record<string, string> | null;
  /** Vector box layer rendered inside the moving span so it shares transform and opacity. */
  boxLayer?: ReactNode;
  /** Static text opacity applied inside the moving span so it never multiplies `boxLayer`. */
  textOpacity?: number;
  effects?: TextEffectStyle | null;
}

/** Moving text of a hook or label, shared by the stage preview and the picker samples. */
export function AnimatedTextOverlay({
  text,
  marks,
  charCount,
  inType,
  outType,
  elapsed,
  total,
  reducedMotion,
  innerBoxStyle,
  boxLayer,
  textOpacity = 1,
  effects = null,
}: AnimatedTextOverlayProps) {
  const outputCanvas = useOutputCanvas();
  const state = inOutAnimState(inType, outType, elapsed, total, charCount, reducedMotion);
  const typed = state.chars !== null ? splitTyped(text, state.chars) : null;
  const letters = typed ? (
    <>
      <MarkedText text={typed[0]} marks={marks} />
      <span style={{ opacity: 0 }}>{typed[1]}</span>
    </>
  ) : (
    <MarkedText text={text} marks={marks} />
  );
  const hasTextOpacity = textOpacity < 1;
  const textContent = hasTextOpacity ? <span style={{ opacity: textOpacity }}>{letters}</span> : letters;
  const { opacity, ...motion } = animStyle(state, 100 / outputCanvas.height);

  if (!hasAnyTextEffect(effects, outputCanvas)) {
    return (
      <span
        className="editor-anim-inner"
        style={{
          position: boxLayer ? "relative" : undefined,
          display: "inline-block",
          transformOrigin: "center",
          ...innerBoxStyle,
          ...motion,
          opacity,
        }}
      >
        {boxLayer}
        {boxLayer || hasTextOpacity ? (
          <span
            style={{
              position: boxLayer ? "relative" : undefined,
              zIndex: boxLayer ? 1 : undefined,
              opacity: hasTextOpacity ? textOpacity : undefined,
            }}
          >
            {letters}
          </span>
        ) : (
          letters
        )}
      </span>
    );
  }

  const copies = textCopySpecs(effects, outputCanvas);
  const hardFilter = shadowFilter(effects?.shadow ?? null, outputCanvas);
  const motionStyle: CSSProperties = {
    display: "inline-block",
    transformOrigin: "center",
    ...motion,
    opacity,
  };

  // Filters and copy offsets sit outside the motion transform so zoom/pop never scales shadow distance or blur.
  return (
    <span
      style={{
        position: "relative",
        display: "inline-block",
        isolation: "isolate",
        ...innerBoxStyle,
      }}
    >
      {boxLayer ? (
        <span
          className="editor-anim-inner"
          style={{ position: "absolute", inset: 0, ...motionStyle }}
        >
          {boxLayer}
        </span>
      ) : null}
      {copies.map((copy) => (
        <span
          key={copy.kind}
          aria-hidden="true"
          data-text-copy={copy.kind}
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            opacity: copy.opacity,
            transform: copy.transform,
            filter: copy.filter,
          }}
        >
          <span
            className="editor-anim-inner editor-text-copy"
            style={{ ...motionStyle, ...copy.vars }}
          >
            {textContent}
          </span>
        </span>
      ))}
      <span
        data-text-shadow={hardFilter ? "" : undefined}
        style={{
          position: "relative",
          zIndex: 1,
          display: "inline-block",
          filter: hardFilter,
        }}
      >
        <span className="editor-anim-inner" style={motionStyle}>
          {textContent}
        </span>
      </span>
    </span>
  );
}
