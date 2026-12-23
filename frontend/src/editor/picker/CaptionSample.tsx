import type { CaptionAnimation } from "../../api/clips";
import { SUBTITLE_WIDTH_PCT } from "../../lib/clipPreview";
import {
  CAPTION_MAX_WIDTH,
  balanceBreakLines,
  breakLines,
  glueForLanguage,
  textWidth,
  tokenizeText,
} from "../captionLayout";
import { AnimatedCaption } from "../stage/AnimatedCaption";
import { TextBoxLayer } from "../stage/TextBoxLayer";
import { subtitleTextStyle } from "../stage/textOverlayStyle";
import { CANVAS_CENTER_X_PX, CANVAS_CENTER_Y_PX, centeredBoxRects } from "../textBox";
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
  const size = subtitle.assSize;
  const words = tokenizeText(subtitle.uppercase ? text.toUpperCase() : text, language);
  const glue = glueForLanguage(language);
  // Same wrapping as AnimatedCaption, so the box always fits the rows it draws.
  const rowTexts = subtitle.box.enabled
    ? balanceBreakLines(words, fontFamily, size, CAPTION_MAX_WIDTH, glue).map((row) => row.join(glue))
    : breakLines(words, fontFamily, size, CAPTION_MAX_WIDTH, glue).map((row) =>
        row.map((i) => words[i]).join(glue),
      );
  const rowWidths = rowTexts.map((row) => textWidth(row, fontFamily, size));
  const paddingPx = subtitle.box.enabled ? Math.max(4, Math.round(subtitle.box.padding * 0.6)) : 0;
  const boxRects = subtitle.box.enabled
    ? centeredBoxRects(rowTexts, fontFamily, size, CANVAS_CENTER_X_PX, CANVAS_CENTER_Y_PX, subtitle.box)
    : [];

  return (
    <SampleStage
      heightPx={sampleStageHeightPx(subtitle.fontPct, Math.max(...rowWidths), paddingPx)}
    >
      <div
        className="anim-sample-text"
        style={{
          ...subtitleTextStyle(preview),
          position: subtitle.box.enabled ? "relative" : undefined,
          maxWidth: subtitle.box.enabled ? undefined : `${SUBTITLE_WIDTH_PCT}%`,
        }}
      >
        {boxRects.length > 0 ? <TextBoxLayer rects={boxRects} box={subtitle.box} local /> : null}
        <div style={boxRects.length > 0 ? { position: "relative", zIndex: 1 } : undefined}>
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
            boxed={subtitle.box.enabled}
          />
        </div>
      </div>
    </SampleStage>
  );
}
