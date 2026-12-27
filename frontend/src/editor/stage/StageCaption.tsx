import type { TextEffectStyle } from "../../lib/clipPreview";
import type { Emphasis } from "../emphasis";
import { AnimatedCaption, type AnimatedCaptionProps } from "./AnimatedCaption";
import { EmphasisCaption } from "./EmphasisCaption";
import { TextEffects } from "./TextEffects";

export interface StageCaptionProps extends AnimatedCaptionProps {
  /** From `resolveEmphasis`; null draws the plain caption. */
  emphasis: Emphasis | null;
  effects: TextEffectStyle | null;
}

/** Caption text of every preview: with an emphasized active word, or plain. */
export function StageCaption({ emphasis, effects, boxed, ...caption }: StageCaptionProps) {
  if (emphasis) return <EmphasisCaption {...caption} emphasis={emphasis} effects={effects} />;
  return (
    <TextEffects effects={effects} block>
      <AnimatedCaption {...caption} boxed={boxed} />
    </TextEffects>
  );
}
