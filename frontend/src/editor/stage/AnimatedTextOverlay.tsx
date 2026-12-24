import type { ReactNode } from "react";
import type { PreviewShadowStyle } from "../../lib/clipPreview";
import { animStyle, inOutAnimState } from "./AnimatedCaption";
import { TextShadow } from "./TextShadow";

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
  shadow?: PreviewShadowStyle | null;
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
  shadow = null,
}: AnimatedTextOverlayProps) {
  const state = inOutAnimState(inType, outType, elapsed, total, charCount, reducedMotion);
  const letters =
    state.chars !== null ? (
      <>
        {text.slice(0, state.chars)}
        <span style={{ opacity: 0 }}>{text.slice(state.chars)}</span>
      </>
    ) : (
      text
    );
  const { opacity, ...motion } = animStyle(state);
  // libass fades text and shadow separately, so the shadow shows through half-faded letters. With a shadow,
  // the opacity therefore goes inside its filter, and the box fades on its own.
  const fadeApart = shadow !== null && opacity !== undefined;
  const shownText = (
    <TextShadow shadow={shadow}>
      {fadeApart ? <span style={{ display: "inline-block", opacity }}>{letters}</span> : letters}
    </TextShadow>
  );
  return (
    <span
      className="editor-anim-inner"
      style={{
        position: boxLayer ? "relative" : undefined,
        display: "inline-block",
        transformOrigin: "center",
        ...innerBoxStyle,
        ...motion,
        opacity: fadeApart ? undefined : opacity,
      }}
    >
      {boxLayer && fadeApart ? (
        <span style={{ position: "absolute", inset: 0, opacity }}>{boxLayer}</span>
      ) : (
        boxLayer
      )}
      {boxLayer ? (
        <span style={{ position: "relative", zIndex: 1 }}>{shownText}</span>
      ) : (
        shownText
      )}
    </span>
  );
}
