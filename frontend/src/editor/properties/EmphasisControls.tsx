import { useId, useMemo } from "react";
import { readHighlightBox } from "../../lib/clipPreview";
import { HIGHLIGHT_SCALE_MAX, HIGHLIGHT_SCALE_MIN, KEYWORD_SCALE_MAX, emphasisSupported } from "../emphasis";
import { BoxColors } from "../library/keyword/BoxColors";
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

const SPOKEN_WORD_TEXTS = {
  group: "Penekanan kata aktif",
  color: "Warna kata aktif",
  font: "Huruf kata aktif",
  fontTitle: "Pilih huruf kata aktif",
  fontHelp: "Khusus kata yang sedang diucapkan di mode Kata aktif.",
  scale: "Skala kata aktif",
  box: "Kotak sorot",
};
const KEYWORD_TEXTS = {
  group: "Penekanan kata kunci",
  color: "Warna kata kunci",
  font: "Huruf kata kunci",
  fontTitle: "Pilih huruf kata kunci",
  fontHelp: "Khusus kata yang ditandai di mode Kata kunci.",
  scale: "Ukuran kata kunci",
  box: "Kotak kata kunci",
};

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

/** Color, size, second font, and box of the word being spoken or of the keywords, shown only where the render uses them. */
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
  const isKeyword = styleMode === "keyword";
  const highlightsWords = isKeyword || styleMode === "highlight_word";
  const texts = isKeyword ? KEYWORD_TEXTS : SPOKEN_WORD_TEXTS;
  const scaleMax = isKeyword ? KEYWORD_SCALE_MAX : HIGHLIGHT_SCALE_MAX;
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

  const supported = isKeyword || emphasisSupported(styleMode, animation);
  const disabled = locked || !supported;
  // A larger size left over from keyword mode is drawn at the limit of this mode.
  const scale =
    typeof subtitle.highlight_scale === "number"
      ? Math.min(scaleMax, subtitle.highlight_scale)
      : HIGHLIGHT_SCALE_MIN;
  const highlightBox = readHighlightBox(subtitle.highlight_box);
  const scalePct = Math.round(scale * 100);
  const activeColor =
    typeof subtitle.highlight_color === "string" ? subtitle.highlight_color : DEFAULT_ACTIVE_COLOR;
  const secondFont =
    typeof subtitle.highlight_font === "string" && subtitle.highlight_font !== mainFont
      ? subtitle.highlight_font
      : "";

  return (
    <div className="editor-box-controls" role="group" aria-label={texts.group}>
      <label className="editor-field">
        <span>{texts.color}</span>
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
            label={texts.font}
            title={texts.fontTitle}
            description={texts.fontHelp}
            options={activeFontOptions}
            value={secondFont}
            disabled={disabled}
            ariaDescribedBy={supported ? undefined : hintId}
            highlightPreview
            onPick={(value) => onCommit(["highlight_font"], value === "" ? null : value)}
          />
          <label className="editor-field">
            <span>{`${texts.scale} (${scalePct}%)`}</span>
            <GestureSliderInput
              aria-label={texts.scale}
              aria-describedby={supported ? undefined : hintId}
              min={HIGHLIGHT_SCALE_MIN * 100}
              max={scaleMax * 100}
              step={SCALE_STEP_PCT}
              value={scalePct}
              disabled={disabled}
              onPreviewValue={(val) => onPreview(["highlight_scale"], Math.round(val) / 100)}
              onCommit={() => onCommit(["highlight_scale"], scale)}
            />
          </label>
          <BoxControls
            label={texts.box}
            box={readBoxControlValues(subtitle.highlight_box, DEFAULT_HIGHLIGHT_BOX, false)}
            allowWidth={false}
            allowFill={false}
            locked={disabled}
            onPreview={(key, value) => onPreview(["highlight_box", key], value)}
            onCommit={(key, value) => onCommit(["highlight_box", key], value)}
          />
          {isKeyword && highlightBox.enabled ? (
            <BoxColors
              colors={highlightBox.colors}
              locked={locked}
              onPreview={(colors) => onPreview(["highlight_box", "colors"], colors)}
              onCommit={(colors) => onCommit(["highlight_box", "colors"], colors)}
            />
          ) : null}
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
