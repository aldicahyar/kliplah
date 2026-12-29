import { useId, useMemo } from "react";
import { HIGHLIGHT_SCALE_MAX, HIGHLIGHT_SCALE_MIN, emphasisSupported } from "../emphasis";
import { readCaptionStyle } from "../picker/CaptionAnimationPickers";
import { FontPickerButton, type FontPickerOption } from "../picker/FontPicker";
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
/** Same default as `highlight_color` in backend/app/domain/style.py. */
const DEFAULT_ACTIVE_COLOR = "#FFE14D";
const UNSUPPORTED_HINT =
  "Hanya untuk subtitel tanpa animasi atau Kata aktif (pop, bounce, zoom, rise, wiggle).";
const SCALE_STEP_PCT = 5;

export interface EmphasisControlsProps {
  /** `style.subtitle` of the clip. */
  subtitle: Record<string, unknown>;
  fonts: string[];
  mainFont: string;
  hasSweepLine: boolean;
  locked: boolean;
  /** `path` is relative to `style.subtitle`. */
  onPreview: (path: string[], value: unknown) => void;
  onCommit: (path: string[], value: unknown) => void;
}

/** Color, size, second font, and highlight box of the word being spoken, shown only where the render uses them. */
export function EmphasisControls({
  subtitle,
  fonts,
  mainFont,
  hasSweepLine,
  locked,
  onPreview,
  onCommit,
}: EmphasisControlsProps) {
  const hintId = useId();
  const { styleMode, animation } = readCaptionStyle({ subtitle });
  const highlightsWords = styleMode === "highlight_word";
  const isClipSweep = animation.mode === "active" && animation.type === "sweep";
  const activeFontOptions = useMemo<FontPickerOption[]>(
    () => [
      { value: "", label: "Sama dengan huruf utama", previewFamily: mainFont },
      ...fonts
        .filter((family) => family !== mainFont)
        .map((family) => ({ value: family, label: family, previewFamily: family })),
    ],
    [fonts, mainFont],
  );
  // Sweep paints with the active word color in line captions too, including when only one line overrides it.
  if (!highlightsWords && !isClipSweep && !hasSweepLine) return null;

  const supported = emphasisSupported(styleMode, animation);
  const disabled = locked || !supported;
  const scale =
    typeof subtitle.highlight_scale === "number" ? subtitle.highlight_scale : HIGHLIGHT_SCALE_MIN;
  const scalePct = Math.round(scale * 100);
  const activeColor =
    typeof subtitle.highlight_color === "string" ? subtitle.highlight_color : DEFAULT_ACTIVE_COLOR;
  const secondFont =
    typeof subtitle.highlight_font === "string" && subtitle.highlight_font !== mainFont
      ? subtitle.highlight_font
      : "";

  return (
    <div className="editor-box-controls" role="group" aria-label="Penekanan kata aktif">
      <label className="editor-field">
        <span>Warna kata aktif</span>
        <input
          type="color"
          value={activeColor}
          disabled={locked}
          onChange={(e) => onPreview(["highlight_color"], e.target.value)}
          onBlur={() => onCommit(["highlight_color"], activeColor)}
        />
      </label>
      {highlightsWords ? (
        <>
          <FontPickerButton
            label="Huruf kata aktif"
            title="Pilih huruf kata aktif"
            description="Khusus kata yang sedang diucapkan di mode Kata aktif."
            options={activeFontOptions}
            value={secondFont}
            disabled={disabled}
            ariaDescribedBy={supported ? undefined : hintId}
            highlightPreview
            onPick={(value) => onCommit(["highlight_font"], value === "" ? null : value)}
          />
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
        </>
      ) : null}
    </div>
  );
}
