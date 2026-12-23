import type { ReactNode } from "react";
import { animStyle, inOutAnimState } from "./AnimatedCaption";

export interface AnimatedTextOverlayProps {
  text: string;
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
}

/** Moving text of a hook or label, shared by the stage preview and the picker samples. */
export function AnimatedTextOverlay({
  text,
  charCount,
  inType,
  outType,
  elapsed,
  total,
  reducedMotion,
  innerBoxStyle,
  boxLayer,
}: AnimatedTextOverlayProps) {
  const state = inOutAnimState(inType, outType, elapsed, total, charCount, reducedMotion);
  return (
    <span
      className="editor-anim-inner"
      style={{
        position: boxLayer ? "relative" : undefined,
        display: "inline-block",
        transformOrigin: "center",
        ...innerBoxStyle,
        ...animStyle(state),
      }}
    >
      {boxLayer}
      {boxLayer ? (
        <span style={{ position: "relative", zIndex: 1 }}>
          {state.chars !== null ? (
            <>
              {text.slice(0, state.chars)}
              <span style={{ opacity: 0 }}>{text.slice(state.chars)}</span>
            </>
          ) : (
            text
          )}
        </span>
      ) : state.chars !== null ? (
        <>
          {text.slice(0, state.chars)}
          <span style={{ opacity: 0 }}>{text.slice(state.chars)}</span>
        </>
      ) : (
        text
      )}
    </span>
  );
}
