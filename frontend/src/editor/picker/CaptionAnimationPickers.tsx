import type { ReactNode } from "react";
import type { CaptionAnimation, SubtitleLine } from "../../api/clips";
import { readSubtitleMode, type SubtitleMode } from "../../lib/clipPreview";
import {
  ACTIVE_TYPE_OPTIONS,
  CAPTION_MODE_OPTIONS,
  LINE_ANIMATION_OPTIONS,
  SUBTITLE_MODE_OPTIONS,
  WORD_TYPE_OPTIONS,
  animationOptionsFor,
  coerceCaptionAnimation,
} from "../animationOptions";
import type { EditAction } from "../doc";
import { shownCaptionAnimation } from "../keyword/captionLook";
import type { StyleAction } from "../keyword/keywordDoc";
import { AnimationPickerButton } from "./AnimationPickerButton";
import { CaptionSample } from "./CaptionSample";
import { sampleSourceText, sampleText, type SubtitleLanguageMode } from "./animationSample";

const SAMPLE_FALLBACK = "Contoh teks subtitel";
const NO_ANIMATION: CaptionAnimation = { mode: "none", type: "pop" };
const SUBTITLE_MODE_HELP =
  "Sorot kata mewarnai kata yang sedang diucapkan. Kata kunci mewarnai kata penting yang ditandai.";
const MOVING_MODE_HELP: Record<"word" | "active", string> = {
  word: "Per kata: kata muncul satu per satu.",
  active: "Kata aktif: kata yang diucapkan diberi gerak.",
};
const CAPTION_MODE_HELP = `${MOVING_MODE_HELP.word} ${MOVING_MODE_HELP.active}`;
const LINE_MODE_HELP = "Ikuti klip memakai animasi subtitel di tab Gaya.";

type DrawCaption = (
  animation: CaptionAnimation,
  timeS: number | null,
  styleMode?: SubtitleMode,
) => ReactNode;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ClipCaptionStyle {
  styleMode: SubtitleMode;
  languageMode: SubtitleLanguageMode;
  animation: CaptionAnimation;
}

/** Caption choices of the clip, with the same defaults as the stage preview. */
export function readCaptionStyle(docStyle: Record<string, unknown>): ClipCaptionStyle {
  const subtitle = isRecord(docStyle.subtitle) ? docStyle.subtitle : {};
  const animation = isRecord(subtitle.animation) ? subtitle.animation : {};
  const styleMode = readSubtitleMode(subtitle.mode);
  const mode = animation.mode === "word" || animation.mode === "active" ? animation.mode : "none";
  const languageMode =
    subtitle.language_mode === "bilingual" || subtitle.language_mode === "original"
      ? subtitle.language_mode
      : "target";
  return {
    styleMode,
    languageMode,
    animation: shownCaptionAnimation(
      styleMode,
      coerceCaptionAnimation(mode, typeof animation.type === "string" ? animation.type : "pop"),
    ),
  };
}

function captionDrawer(
  docStyle: Record<string, unknown>,
  line: SubtitleLine | null,
  language: string | null,
): DrawCaption {
  const clip = readCaptionStyle(docStyle);
  const text = sampleText(sampleSourceText(line, clip.languageMode), language, "");
  return (animation, timeS, styleMode = clip.styleMode) => (
    <CaptionSample
      docStyle={docStyle}
      text={text || SAMPLE_FALLBACK}
      // The fallback is Indonesian: split by the video language it could fall apart into letters.
      language={text ? language : null}
      animation={animation}
      styleMode={styleMode}
      timeS={timeS}
    />
  );
}

interface CaptionTypePickerProps {
  label: string;
  animation: CaptionAnimation;
  locked: boolean;
  draw: DrawCaption;
  onPick: (animation: CaptionAnimation) => void;
}

/** Kind of motion inside a moving mode; there is nothing to pick for a still caption. */
function CaptionTypePicker({ label, animation, locked, draw, onPick }: CaptionTypePickerProps) {
  const { mode } = animation;
  if (mode === "none") return null;
  return (
    <AnimationPickerButton
      label={label}
      description={MOVING_MODE_HELP[mode]}
      options={mode === "active" ? ACTIVE_TYPE_OPTIONS : WORD_TYPE_OPTIONS}
      value={animation.type}
      locked={locked}
      renderSample={(type, timeS) => draw(coerceCaptionAnimation(mode, type), timeS)}
      onPick={(type) => onPick(coerceCaptionAnimation(mode, type))}
    />
  );
}

interface CaptionPickersProps {
  docStyle: Record<string, unknown>;
  language: string | null;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

export interface SubtitleAnimationPickersProps extends CaptionPickersProps {
  sampleLine: SubtitleLine | null;
  onApplyStyle: (action: StyleAction) => void;
}

export function SubtitleAnimationPickers({
  docStyle,
  sampleLine,
  language,
  locked,
  onApplyStyle,
  dispatch,
}: SubtitleAnimationPickersProps) {
  const { styleMode, animation } = readCaptionStyle(docStyle);
  const draw = captionDrawer(docStyle, sampleLine, language);
  const setAnimation = (value: CaptionAnimation) =>
    dispatch({ type: "setStyle", path: ["subtitle", "animation"], value });

  return (
    <>
      <AnimationPickerButton
        label="Mode subtitel"
        description={SUBTITLE_MODE_HELP}
        options={SUBTITLE_MODE_OPTIONS}
        value={styleMode}
        locked={locked}
        renderSample={(mode, timeS) => draw(NO_ANIMATION, timeS, mode)}
        onPick={(value) => onApplyStyle({ type: "setStyle", path: ["subtitle", "mode"], value })}
      />
      <AnimationPickerButton
        label="Animasi subtitel"
        description={styleMode === "keyword" ? MOVING_MODE_HELP.word : CAPTION_MODE_HELP}
        options={animationOptionsFor(CAPTION_MODE_OPTIONS, styleMode)}
        value={animation.mode}
        locked={locked}
        renderSample={(mode, timeS) => draw(coerceCaptionAnimation(mode, animation.type), timeS)}
        onPick={(mode) => setAnimation(coerceCaptionAnimation(mode, animation.type))}
      />
      <CaptionTypePicker
        label="Jenis animasi subtitel"
        animation={animation}
        locked={locked}
        draw={draw}
        onPick={setAnimation}
      />
    </>
  );
}

export interface LineAnimationPickersProps extends CaptionPickersProps {
  line: SubtitleLine;
}

export function LineAnimationPickers({
  line,
  docStyle,
  language,
  locked,
  dispatch,
}: LineAnimationPickersProps) {
  const draw = captionDrawer(docStyle, line, language);
  const { styleMode } = readCaptionStyle(docStyle);
  const own = line.animation
    ? shownCaptionAnimation(styleMode, coerceCaptionAnimation(line.animation.mode, line.animation.type))
    : null;
  const resolve = (choice: "inherit" | CaptionAnimation["mode"]): CaptionAnimation | null =>
    choice === "inherit" ? null : coerceCaptionAnimation(choice, own?.type ?? "pop");
  const setAnimation = (animation: CaptionAnimation | null) =>
    dispatch({ type: "setLineAnimation", id: line.id, animation });

  return (
    <>
      <AnimationPickerButton
        label="Animasi baris"
        description={LINE_MODE_HELP}
        options={animationOptionsFor(LINE_ANIMATION_OPTIONS, styleMode)}
        value={own?.mode ?? "inherit"}
        locked={locked}
        renderSample={(choice, timeS) =>
          draw(resolve(choice) ?? readCaptionStyle(docStyle).animation, timeS)
        }
        onPick={(choice) => setAnimation(resolve(choice))}
      />
      {own ? (
        <CaptionTypePicker
          label="Jenis animasi baris"
          animation={own}
          locked={locked}
          draw={draw}
          onPick={setAnimation}
        />
      ) : null}
    </>
  );
}
