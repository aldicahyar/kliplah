import { memo, useState, type FocusEvent } from "react";
import type { StylePreset } from "../../api/system";
import { SUBTITLE_MARGIN_PCT, type EffectivePreviewStyle } from "../../lib/clipPreview";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import { isRecord, readInOutAnimation } from "../../lib/overlayEdit";
import { SAMPLE_LINE_END_S, buildSampleLine, loopTime } from "../picker/animationSample";
import { readCaptionStyle } from "../picker/CaptionAnimationPickers";
import { useSamplePreview } from "../picker/SampleStage";
import { useSampleClock } from "../picker/useSampleClock";
import { AnimatedCaption } from "../stage/AnimatedCaption";
import { AnimatedTextOverlay } from "../stage/AnimatedTextOverlay";
import {
  anchorPositionStyle,
  boxOverlayStyle,
  boxPlacement,
  hookTextStyle,
  subtitleTextStyle,
} from "../stage/textOverlayStyle";
import { CANVAS_H } from "../stageGeometry";
import { presetWordsPerLine } from "../stylePresets";
import { useReducedMotion } from "../useReducedMotion";

const SAMPLE_HOOK = "JUDUL HOOK";
const SAMPLE_CAPTION_WORDS = ["Ini", "contoh", "kata", "subtitle"];
const SAMPLE_LANGUAGE = "id";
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
  const isAnimated = animation.in !== "none" || animation.out !== "none";
  const box = boxPlacement(hook.box.enabled, isAnimated, false);
  const boxStyle = boxOverlayStyle(hook.box);

  return (
    <span
      className="clip-hook-overlay"
      style={{
        ...anchorPositionStyle(hook.anchor, hook.offsetPct),
        ...hookTextStyle(hook, fontFamily),
        ...(box.outer ? boxStyle : {}),
      }}
    >
      <AnimatedTextOverlay
        text={wrapText(SAMPLE_HOOK, hookMaxWidth(hook.assSize))}
        charCount={SAMPLE_HOOK.length}
        inType={animation.in}
        outType={animation.out}
        elapsed={timeS ?? STILL_HOOK_S}
        total={SAMPLE_LINE_END_S}
        reducedMotion={false}
        innerBoxStyle={box.inner ? boxStyle : null}
      />
    </span>
  );
}

function CaptionSample({ preset, preview, timeS }: SampleProps) {
  const { subtitle, fontFamily } = preview;
  const wordCount = presetWordsPerLine(preset.style) ?? SAMPLE_CAPTION_WORDS.length;

  return (
    <span
      className="clip-subtitle-overlay"
      style={{
        ...anchorPositionStyle(subtitle.anchor, subtitle.offsetPct),
        left: `${SUBTITLE_MARGIN_PCT}%`,
        right: `${SUBTITLE_MARGIN_PCT}%`,
        ...subtitleTextStyle(preview),
      }}
    >
      <AnimatedCaption
        line={buildSampleLine(SAMPLE_CAPTION_WORDS.slice(0, wordCount).join(" "), SAMPLE_LANGUAGE)}
        clipAnimation={readCaptionStyle(preset.style).animation}
        outTime={timeS ?? STILL_CAPTION_S}
        reducedMotion={false}
        style={{
          fontFamily,
          size: (subtitle.lineHeightPct / 100) * CANVAS_H,
          color: subtitle.color,
          highlightColor: subtitle.highlightColor,
          mode: subtitle.mode,
          uppercase: subtitle.uppercase,
          languageMode: "target",
        }}
        language={SAMPLE_LANGUAGE}
      />
    </span>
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
}

export const StylePresetTile = memo(function StylePresetTile({
  preset,
  active,
  locked,
  onApply,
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
      <span className="style-preset-name">{preset.name}</span>
    </button>
  );
});
