import { memo, useState, type FocusEvent } from "react";
import type { StylePreset } from "../../api/system";
import { SUBTITLE_MARGIN_PCT, type EffectivePreviewStyle } from "../../lib/clipPreview";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import { isRecord, readInOutAnimation } from "../../lib/overlayEdit";
import { SAMPLE_LINE_END_S, buildSampleLine, loopTime } from "../picker/animationSample";
import { readCaptionStyle } from "../picker/CaptionAnimationPickers";
import { useSamplePreview } from "../picker/SampleStage";
import { useSampleClock } from "../picker/useSampleClock";
import { AnimatedTextOverlay } from "../stage/AnimatedTextOverlay";
import { StageCaption } from "../stage/StageCaption";
import { TextBoxLayer, resolveStageSubtitleBox } from "../stage/TextBoxLayer";
import { toTextEffectStyle } from "../stage/TextEffects";
import {
  anchorPositionStyle,
  hookTextStyle,
  subtitleTextStyle,
} from "../stage/textOverlayStyle";
import { CANVAS_H } from "../stageGeometry";
import { CANVAS_WIDTH_PX, centeredBoxRects } from "../textBox";
import { resolveCaptionLook } from "../keyword/captionLook";
import { titleMarks } from "../keyword/titleMarks";
import type { TextMark } from "../keyword/textMarks";
import { presetWordsPerLine } from "../stylePresets";
import { useReducedMotion } from "../useReducedMotion";

const SAMPLE_HOOK = "JUDUL HOOK";
const SAMPLE_CAPTION_WORDS = ["Ini", "contoh", "kata", "subtitle"];
const SAMPLE_LANGUAGE = "id";
/** "contoh" and "HOOK" stand out in styles that color words. */
const SAMPLE_MARKS: TextMark[] = [{ i: 1, by: "auto" }];
/** Last word already spoken, so every word is visible in a still tile. */
const STILL_CAPTION_S = SAMPLE_LINE_END_S - 0.1;
/** Between the in and out motion of the hook. */
const STILL_HOOK_S = SAMPLE_LINE_END_S / 2;

interface SampleProps {
  preset: StylePreset;
  preview: EffectivePreviewStyle;
  /** Seconds into the sample; null draws a still. */
  timeS: number | null;
}

function HookSample({ preset, preview, timeS }: SampleProps) {
  const { hook, fontFamily } = preview;
  const hookStyle = isRecord(preset.style.hook) ? preset.style.hook : {};
  const animation = readInOutAnimation(hookStyle.animation);
  const wrapped = wrapText(SAMPLE_HOOK, hookMaxWidth(hook.assSize));
  const boxRects = hook.box.enabled
    ? centeredBoxRects(wrapped.split("\n"), fontFamily, hook.assSize, CANVAS_WIDTH_PX / 2, CANVAS_H / 2, hook.box)
    : [];
  const boxLayer = boxRects.length > 0 ? <TextBoxLayer rects={boxRects} box={hook.box} local /> : undefined;

  return (
    <span
      className="clip-hook-overlay"
      style={{
        ...anchorPositionStyle(hook.anchor, hook.offsetPct),
        ...hookTextStyle(hook, fontFamily),
      }}
    >
      <AnimatedTextOverlay
        text={wrapped}
        marks={titleMarks(SAMPLE_HOOK, SAMPLE_MARKS, hook.markColor, SAMPLE_LANGUAGE)}
        charCount={SAMPLE_HOOK.length}
        inType={animation.in}
        outType={animation.out}
        elapsed={timeS ?? STILL_HOOK_S}
        total={SAMPLE_LINE_END_S}
        reducedMotion={false}
        innerBoxStyle={null}
        boxLayer={boxLayer}
        effects={toTextEffectStyle(hook)}
      />
    </span>
  );
}

function CaptionSample({ preset, preview, timeS }: SampleProps) {
  const { subtitle, fontFamily } = preview;
  const wordCount = presetWordsPerLine(preset.style) ?? SAMPLE_CAPTION_WORDS.length;
  const sampleText = SAMPLE_CAPTION_WORDS.slice(0, wordCount).join(" ");
  const sampleLine = { ...buildSampleLine(sampleText, SAMPLE_LANGUAGE), marks: SAMPLE_MARKS };
  const { animation } = readCaptionStyle(preset.style);
  const look = resolveCaptionLook(preview, sampleLine, 0, "target");
  const subBoxInfo = resolveStageSubtitleBox(sampleLine, look, "target", SAMPLE_LANGUAGE);

  return (
    <>
      {subBoxInfo ? (
        <TextBoxLayer rects={subBoxInfo.rects} box={subtitle.box} style={{ zIndex: 2 }} />
      ) : null}
      <span
        className="clip-subtitle-overlay"
        style={{
          ...(subBoxInfo
            ? { top: `${subBoxInfo.topPct}%`, bottom: "auto", left: "0%", right: "0%" }
            : {
                ...anchorPositionStyle(subtitle.anchor, subtitle.offsetPct),
                left: `${SUBTITLE_MARGIN_PCT}%`,
                right: `${SUBTITLE_MARGIN_PCT}%`,
              }),
          ...subtitleTextStyle(preview),
        }}
      >
        <StageCaption
          line={sampleLine}
          clipAnimation={animation}
          outTime={timeS ?? STILL_CAPTION_S}
          reducedMotion={false}
          style={{
            fontFamily,
            size: subtitle.assSize,
            color: subtitle.color,
            highlightColor: subtitle.highlightColor,
            mode: subtitle.mode,
            uppercase: subtitle.uppercase,
            languageMode: "target",
          }}
          language={SAMPLE_LANGUAGE}
          boxed={subBoxInfo !== null}
          emphasis={look.emphasis}
          keyword={look.keyword}
          effects={toTextEffectStyle(subtitle)}
        />
      </span>
    </>
  );
}

/** Miniature of the stage with a sample hook and caption. */
function PresetSample({ preset, timeS }: Omit<SampleProps, "preview">) {
  const preview = useSamplePreview(preset.style);
  return (
    <span className="style-preset-sample" aria-hidden="true">
      <span className="style-preset-stage">
        <HookSample preset={preset} preview={preview} timeS={timeS} />
        <CaptionSample preset={preset} preview={preview} timeS={timeS} />
      </span>
    </span>
  );
}

export interface StylePresetTileProps {
  preset: StylePreset;
  active: boolean;
  locked: boolean;
  onApply: (preset: StylePreset) => void;
  hideName?: boolean;
}

export const StylePresetTile = memo(function StylePresetTile({
  preset,
  active,
  locked,
  onApply,
  hideName = false,
}: StylePresetTileProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const reducedMotion = useReducedMotion();
  // A disabled button gets no leave or blur event, so the tile would move again once unlocked.
  if (locked && (hovered || focused)) {
    setHovered(false);
    setFocused(false);
  }
  const moving = (hovered || focused) && !reducedMotion;
  const elapsedS = useSampleClock(moving);

  return (
    <button
      type="button"
      className="style-preset-tile"
      aria-label={`Terapkan preset ${preset.name}: ${preset.description}`}
      aria-pressed={active}
      title={preset.description}
      disabled={locked}
      onClick={() => onApply(preset)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      // A mouse click also focuses the tile; only keyboard focus should keep it moving.
      onFocus={(e: FocusEvent<HTMLButtonElement>) =>
        setFocused(e.currentTarget.matches(":focus-visible"))
      }
      onBlur={() => setFocused(false)}
    >
      <PresetSample preset={preset} timeS={moving ? loopTime(elapsedS) : null} />
      {hideName ? null : <span className="style-preset-name">{preset.name}</span>}
    </button>
  );
});
