import type { CaptionAnimation } from "../../api/clips";
import { SUBTITLE_WIDTH_PCT } from "../../lib/clipPreview";
import {
  CAPTION_MAX_WIDTH,
  breakLines,
  glueForLanguage,
  textWidth,
  tokenizeText,
} from "../captionLayout";
import { CANVAS_H } from "../stageGeometry";
import { AnimatedCaption } from "../stage/AnimatedCaption";
import { boxPaddingXPx, subtitleTextStyle } from "../stage/textOverlayStyle";
import { SampleStage, useSamplePreview } from "./SampleStage";
import { buildSampleLine, sampleStageHeightPx, stillCaptionTime } from "./animationSample";

export interface CaptionSampleProps {
  docStyle: Record<string, unknown>;
  text: string;
  language: string | null;
  animation: CaptionAnimation;
  styleMode: "line" | "highlight_word";
  timeS: number | null;
}

export function CaptionSample({
  docStyle,
  text,
  language,
  animation,
  styleMode,
  timeS,
}: CaptionSampleProps) {
  const preview = useSamplePreview(docStyle);
  const { subtitle, fontFamily } = preview;
  const size = (subtitle.lineHeightPct / 100) * CANVAS_H;
  const words = tokenizeText(subtitle.uppercase ? text.toUpperCase() : text, language);
  const glue = glueForLanguage(language);
  const rowWidths = breakLines(words, fontFamily, size, CAPTION_MAX_WIDTH, glue).map((row) =>
    textWidth(row.map((i) => words[i]).join(glue), fontFamily, size),
  );

  const paddingPx = subtitle.box.enabled ? boxPaddingXPx(subtitle.box) : 0;

  return (
    <SampleStage
      heightPx={sampleStageHeightPx(subtitle.fontPct, Math.max(...rowWidths), paddingPx)}
    >
      <div
        className="anim-sample-text"
        style={{ ...subtitleTextStyle(preview), maxWidth: `${SUBTITLE_WIDTH_PCT}%` }}
      >
        <AnimatedCaption
          line={buildSampleLine(text, language)}
          clipAnimation={animation}
          // A still frame is drawn as a frozen moment of the motion, unlike the stage preview,
          // which shows the end state under reduced motion.
          outTime={timeS ?? stillCaptionTime(animation, words[1]?.length ?? 0)}
          reducedMotion={false}
          style={{
            fontFamily,
            size,
            color: subtitle.color,
            highlightColor: subtitle.highlightColor,
            mode: styleMode,
            uppercase: subtitle.uppercase,
            languageMode: "target",
          }}
          language={language}
        />
      </div>
    </SampleStage>
  );
}
