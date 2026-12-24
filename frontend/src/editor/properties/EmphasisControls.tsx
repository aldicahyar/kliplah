import { useId } from "react";
import { HIGHLIGHT_SCALE_MAX, HIGHLIGHT_SCALE_MIN, emphasisSupported } from "../emphasis";
import { readCaptionStyle } from "../picker/CaptionAnimationPickers";
import { BoxControls, readBoxControlValues, type BoxStyleValues } from "./BoxControls";
import { GestureSliderInput } from "./SliderField";

/** Same defaults as `HighlightBox` in backend/app/domain/style.py. */
const DEFAULT_HIGHLIGHT_BOX: BoxStyleValues = {
  enabled: false,
  color: "#FFD21F",
  opacity: 1,
  padding: 10,
  radius: 12,
  width: "text",
  filled: true,
  outline_width: 4,
};
const UNSUPPORTED_HINT =
  "Hanya untuk subtitel tanpa animasi atau Kata aktif (pop, bounce, zoom, rise, wiggle).";
const SCALE_STEP_PCT = 5;

export interface EmphasisControlsProps {
  /** `style.subtitle` of the clip. */
  subtitle: Record<string, unknown>;
  locked: boolean;
  /** `path` is relative to `style.subtitle`. */
  onPreview: (path: string[], value: unknown) => void;
  onCommit: (path: string[], value: unknown) => void;
}

/** Size and highlight box of the word being spoken; only for captions that highlight words. */
export function EmphasisControls({ subtitle, locked, onPreview, onCommit }: EmphasisControlsProps) {
  const hintId = useId();
  const { styleMode, animation } = readCaptionStyle({ subtitle });
  if (styleMode !== "highlight_word") return null;

  const supported = emphasisSupported(styleMode, animation);
  const disabled = locked || !supported;
  const scale =
    typeof subtitle.highlight_scale === "number" ? subtitle.highlight_scale : HIGHLIGHT_SCALE_MIN;
  const scalePct = Math.round(scale * 100);

  return (
    <div className="editor-box-controls" role="group" aria-label="Penekanan kata aktif">
      <label className="editor-field">
        <span>{`Skala kata aktif (${scalePct}%)`}</span>
        <GestureSliderInput
          aria-label="Skala kata aktif"
          aria-describedby={supported ? undefined : hintId}
          min={HIGHLIGHT_SCALE_MIN * 100}
          max={HIGHLIGHT_SCALE_MAX * 100}
          step={SCALE_STEP_PCT}
          value={scalePct}
          disabled={disabled}
          onPreviewValue={(val) => onPreview(["highlight_scale"], Math.round(val) / 100)}
          onCommit={() => onCommit(["highlight_scale"], scale)}
        />
      </label>
      <BoxControls
        label="Kotak sorot"
        box={readBoxControlValues(subtitle.highlight_box, DEFAULT_HIGHLIGHT_BOX, false)}
        allowWidth={false}
        allowFill={false}
        locked={disabled}
        onPreview={(key, value) => onPreview(["highlight_box", key], value)}
        onCommit={(key, value) => onCommit(["highlight_box", key], value)}
      />
      {supported ? null : (
        <p id={hintId} className="key-footnote">
          {UNSUPPORTED_HINT}
        </p>
      )}
    </div>
  );
}
