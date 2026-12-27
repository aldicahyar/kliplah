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
import { resolveEmphasis, widenRowRects, widestActiveRow } from "../emphasis";
import { StageCaption } from "../stage/StageCaption";
import { TextBoxLayer } from "../stage/TextBoxLayer";
import { toTextEffectStyle } from "../stage/TextEffects";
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
  const emphasis = resolveEmphasis({ ...subtitle, mode: styleMode }, animation);
  // Same wrapping as StageCaption, so the box always fits the rows it draws.
  const rows =
    subtitle.box.enabled || emphasis
      ? balanceBreakLines(words, fontFamily, size, CAPTION_MAX_WIDTH, glue)
      : breakLines(words, fontFamily, size, CAPTION_MAX_WIDTH, glue).map((row) => row.map((i) => words[i]));
  const rowTexts = rows.map((row) => row.join(glue));
  const rowWidths = rows.map((row, r) =>
    emphasis
      ? widestActiveRow(row, fontFamily, size, glue, emphasis.scale, emphasis.font)
      : textWidth(rowTexts[r], fontFamily, size),
  );
  const paddingPx = subtitle.box.enabled ? Math.max(4, Math.round(subtitle.box.padding * 0.6)) : 0;
  const plainRects = subtitle.box.enabled
    ? centeredBoxRects(rowTexts, fontFamily, size, CANVAS_CENTER_X_PX, CANVAS_CENTER_Y_PX, subtitle.box)
    : [];
  const boxRects =
    emphasis && subtitle.box.width === "text"
      ? widenRowRects(plainRects, rows, fontFamily, size, glue, emphasis.scale, subtitle.box.padding, emphasis.font)
      : plainRects;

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
          <StageCaption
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
            emphasis={emphasis}
            effects={toTextEffectStyle(subtitle)}
          />
        </div>
      </div>
    </SampleStage>
  );
}
