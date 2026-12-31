import type { TextEffectStyle } from "../../lib/clipPreview";
import type { Emphasis } from "../emphasis";
import { captionAnimation, type Keyword } from "../keyword/captionLook";
import { AnimatedCaption, type AnimatedCaptionProps } from "./AnimatedCaption";
import { EmphasisCaption } from "./EmphasisCaption";
import { KeywordCaption } from "./KeywordCaption";
import { TextEffects } from "./TextEffects";

export interface StageCaptionProps extends AnimatedCaptionProps {
  /** `emphasis` and `keyword` come from `resolveCaptionLook`; with both null the caption is plain. */
  emphasis: Emphasis | null;
  keyword: Keyword | null;
  effects: TextEffectStyle | null;
}

/** Caption text of every preview: with keywords, with an emphasized spoken word, or plain. */
export function StageCaption({ emphasis, keyword, effects, boxed, line, clipAnimation, ...rest }: StageCaptionProps) {
  const caption = {
    ...rest,
    line: { ...line, animation: null },
    clipAnimation: captionAnimation(rest.style.mode, line, clipAnimation),
  };
  if (keyword) return <KeywordCaption {...caption} keyword={keyword} effects={effects} />;
  if (emphasis) return <EmphasisCaption {...caption} emphasis={emphasis} effects={effects} />;
  return (
    <TextEffects effects={effects} block>
      <AnimatedCaption {...caption} boxed={boxed} />
    </TextEffects>
  );
}
