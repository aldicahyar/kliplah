import type { CaptionAnimation, SubtitleLine } from "../../api/clips";
import { SUBTITLE_WIDTH_PCT, type EffectivePreviewStyle, type SubtitleMode } from "../../lib/clipPreview";
import {
  CAPTION_MAX_WIDTH,
  balanceBreakLines,
  breakLines,
  glueForLanguage,
  textWidth,
  tokenizeText,
} from "../captionLayout";
import { widenRowRects, widestActiveRow } from "../emphasis";
import { resolveCaptionLook } from "../keyword/captionLook";
import { keywordBlock, keywordLineBoxRects } from "../keyword/keywordBlock";
import { DEFAULT_CANVAS } from "../canvas";
import { StageCaption } from "../stage/StageCaption";
import { TextBoxLayer } from "../stage/TextBoxLayer";
import { toTextEffectStyle } from "../stage/TextEffects";
import { subtitleTextStyle } from "../stage/textOverlayStyle";
import { CANVAS_CENTER_X_PX, CANVAS_CENTER_Y_PX, centeredBoxRects, type BoxRect } from "../textBox";
import { SampleStage, useSamplePreview } from "./SampleStage";
import { buildSampleLine, sampleStageHeightPx, stillCaptionTime } from "./animationSample";

export interface CaptionSampleProps {
  docStyle: Record<string, unknown>;
  text: string;
  language: string | null;
  animation: CaptionAnimation;
  styleMode: SubtitleMode;
  timeS: number | null;
}

/** The sample word that stands out in keyword mode. */
const SAMPLE_KEYWORD_INDEX = 1;

interface SampleGeometry {
  widestPx: number;
  /** Background of the line, around the middle of the canvas. */
  boxRects: BoxRect[];
}

type SampleLook = ReturnType<typeof resolveCaptionLook>;

function keywordGeometry(line: SubtitleLine, look: SampleLook, language: string | null): SampleGeometry | null {
  if (!look.keyword) return null;
  const { subtitle, fontFamily } = look.preview;
  const text = { fontFamily, size: subtitle.assSize, uppercase: subtitle.uppercase, languageMode: "target" as const };
  const block = keywordBlock(line, text, look.keyword, language, { anchor: "center", offsetY: 0 }, DEFAULT_CANVAS);
  return {
    widestPx: Math.max(...block.rows.map((row) => row.width)),
    boxRects: keywordLineBoxRects(block, subtitle.box, DEFAULT_CANVAS),
  };
}

/** Same wrapping as `StageCaption`, so the box always fits the rows it draws. */
function rowGeometry(
  words: string[],
  { subtitle, fontFamily }: EffectivePreviewStyle,
  emphasis: SampleLook["emphasis"],
  glue: string,
): SampleGeometry {
  const { assSize: size, box } = subtitle;
  const rows =
    box.enabled || emphasis
      ? balanceBreakLines(words, fontFamily, size, CAPTION_MAX_WIDTH, glue)
      : breakLines(words, fontFamily, size, CAPTION_MAX_WIDTH, glue).map((row) => row.map((i) => words[i]));
  const rowTexts = rows.map((row) => row.join(glue));
  const rowWidths = rows.map((row, r) =>
    emphasis
      ? widestActiveRow(row, fontFamily, size, glue, emphasis.scale, emphasis.font)
      : textWidth(rowTexts[r], fontFamily, size),
  );
  const plainRects = box.enabled
    ? centeredBoxRects(rowTexts, fontFamily, size, CANVAS_CENTER_X_PX, CANVAS_CENTER_Y_PX, box)
    : [];
  const boxRects =
    emphasis && box.width === "text"
      ? widenRowRects(plainRects, rows, fontFamily, size, glue, emphasis.scale, box.padding, emphasis.font)
      : plainRects;
  return { widestPx: Math.max(...rowWidths), boxRects };
}

export function CaptionSample({
  docStyle,
  text,
  language,
  animation,
  styleMode,
  timeS,
}: CaptionSampleProps) {
  const clipPreview = useSamplePreview(docStyle);
  const preview = {
    ...clipPreview,
    subtitle: { ...clipPreview.subtitle, mode: styleMode, animation },
  };
  const { subtitle, fontFamily } = preview;
  const size = subtitle.assSize;
  const words = tokenizeText(subtitle.uppercase ? text.toUpperCase() : text, language);
  const line: SubtitleLine = {
    ...buildSampleLine(text, language),
    // Only drawn in keyword mode.
    marks: [{ i: Math.min(SAMPLE_KEYWORD_INDEX, words.length - 1), by: "auto" }],
  };
  const look = resolveCaptionLook(preview, line, 0, "target");
  const { widestPx, boxRects } =
    keywordGeometry(line, look, language) ?? rowGeometry(words, preview, look.emphasis, glueForLanguage(language));
  const paddingPx = subtitle.box.enabled ? Math.max(4, Math.round(subtitle.box.padding * 0.6)) : 0;

  return (
    <SampleStage
      heightPx={sampleStageHeightPx(subtitle.fontPct, widestPx, paddingPx)}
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
            line={line}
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
            emphasis={look.emphasis}
            keyword={look.keyword}
            effects={toTextEffectStyle(subtitle)}
          />
        </div>
      </div>
    </SampleStage>
  );
}
