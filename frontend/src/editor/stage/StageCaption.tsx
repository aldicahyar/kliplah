import type { PreviewShadowStyle } from "../../lib/clipPreview";
import type { Emphasis } from "../emphasis";
import { AnimatedCaption, type AnimatedCaptionProps } from "./AnimatedCaption";
import { EmphasisCaption } from "./EmphasisCaption";
import { TextShadow } from "./TextShadow";

export interface StageCaptionProps extends AnimatedCaptionProps {
  /** From `resolveEmphasis`; null draws the plain caption. */
  emphasis: Emphasis | null;
  shadow: PreviewShadowStyle | null;
}

/** Caption text of every preview: with an emphasized active word, or plain. */
export function StageCaption({ emphasis, shadow, boxed, ...caption }: StageCaptionProps) {
  if (emphasis) return <EmphasisCaption {...caption} emphasis={emphasis} shadow={shadow} />;
  return (
    <TextShadow shadow={shadow} block>
      <AnimatedCaption {...caption} boxed={boxed} />
    </TextShadow>
  );
}
