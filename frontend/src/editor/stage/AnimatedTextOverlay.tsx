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
}: AnimatedTextOverlayProps) {
  const state = inOutAnimState(inType, outType, elapsed, total, charCount, reducedMotion);
  return (
    <span
      className="editor-anim-inner"
      style={{
        display: "inline-block",
        transformOrigin: "center",
        ...innerBoxStyle,
        ...animStyle(state),
      }}
    >
      {state.chars !== null ? (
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
