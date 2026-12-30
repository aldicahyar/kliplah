import { useId } from "react";
import { COVER_TABLE, coverWords, type CoverSpec } from "../../cover/coverDoc";
import type { EditAction } from "../../doc";
import { FontPickerButton, type FontPickerOption } from "../../picker/FontPicker";
import { GestureSliderInput } from "../../properties/SliderField";

const FONT_OPTIONS: FontPickerOption[] = COVER_TABLE.fonts.map((font) => ({
  value: font, label: font, previewFamily: font,
}));
const [MIN_DIM, MAX_DIM] = COVER_TABLE.limits.dim;
const DEFAULT_ACCENT = "#FFD400";

export interface CoverLookProps {
  cover: CoverSpec;
  locked: boolean;
  coversFace: boolean;
  hasSourceLabel: boolean;
  hasLogo: boolean;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

interface AccentProps extends Pick<CoverLookProps, "cover" | "preview" | "commit"> {
  set: (patch: Partial<CoverSpec>) => void;
}

function Accent({ cover, set, preview, commit }: AccentProps) {
  const words = coverWords(cover.text);
  if (words.length === 0) return null;
  const accent = cover.accent_word ?? null;
  const active = accent !== null && accent < words.length ? accent : null;
  const color = cover.accent_color ?? DEFAULT_ACCENT;
  return (
    <div className="editor-field">
      <span aria-hidden="true">Kata aksen</span>
      <div className="cover-words" role="group" aria-label="Kata aksen">
        <button
          type="button"
          className={`editor-btn${active === null ? " is-active" : ""}`}
          aria-pressed={active === null}
          onClick={() => set({ accent_word: null })}
        >
          Tanpa aksen
        </button>
        {words.map((word, index) => (
          <button
            // The same word may occur twice, and its place is what is stored.
            key={index}
            type="button"
            className={`editor-btn${active === index ? " is-active" : ""}`}
            aria-pressed={active === index}
            onClick={() => set({ accent_word: index, accent_color: color })}
          >
            {word}
          </button>
        ))}
      </div>
      {active !== null ? (
        <label className="editor-field">
          <span>Warna aksen</span>
          <input
            type="color"
            value={color}
            onChange={(e) => preview({ type: "patchCover", patch: { accent_color: e.target.value } })}
            onBlur={commit}
          />
        </label>
      ) : null}
    </div>
  );
}

interface SwitchProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  hint?: string;
  onChange: (on: boolean) => void;
}

function Switch({ label, checked, disabled = false, hint, onChange }: SwitchProps) {
  const hintId = useId();
  return (
    <div className="cover-switch">
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{label}</span>
      </label>
      {hint ? (
        <span id={hintId} className="key-footnote">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function CoverLook({
  cover, locked, coversFace, hasSourceLabel, hasLogo, dispatch, preview, commit,
}: CoverLookProps) {
  const set = (patch: Partial<CoverSpec>) => dispatch({ type: "patchCover", patch });
  return (
    <>
      <div className="editor-field">
        <span aria-hidden="true">Tata letak</span>
        <div className="cover-words" role="group" aria-label="Tata letak">
          {COVER_TABLE.layouts.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`editor-btn${cover.layout === id ? " is-active" : ""}`}
              aria-pressed={cover.layout === id}
              onClick={() => set({ layout: id })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {coversFace ? (
        <p className="editor-field-error" role="status">
          Teks menutupi wajah. Coba tata letak lain atau geser gambarnya.
        </p>
      ) : null}
      <FontPickerButton
        label="Jenis huruf"
        title="Pilih jenis huruf sampul"
        description="Huruf tebal yang tetap terbaca pada gambar kecil."
        options={FONT_OPTIONS}
        value={cover.font_family}
        disabled={locked}
        onPick={(value) => {
          const font = COVER_TABLE.fonts.find((item) => item === value);
          if (font) set({ font_family: font });
        }}
      />
      <Switch label="Huruf kapital" checked={cover.uppercase} onChange={(uppercase) => set({ uppercase })} />
      <Accent cover={cover} set={set} preview={preview} commit={commit} />
      <div className="editor-field">
        <span aria-hidden="true">{`Redupkan latar (${cover.dim}%)`}</span>
        <GestureSliderInput
          aria-label="Redupkan latar"
          min={MIN_DIM}
          max={MAX_DIM}
          step={1}
          value={cover.dim}
          onPreviewValue={(value) => preview({ type: "patchCover", patch: { dim: Math.round(value) } })}
          onCommit={commit}
        />
      </div>
      <Switch
        label="Label sumber"
        checked={cover.show_source_label}
        disabled={!hasSourceLabel}
        hint={hasSourceLabel ? undefined : "Isi nama sumber dulu di menu Sumber."}
        onChange={(show_source_label) => set({ show_source_label })}
      />
      <Switch
        label="Logo"
        checked={cover.show_logo}
        disabled={!hasLogo}
        hint={hasLogo ? undefined : "Pilih logo dulu di menu Logo."}
        onChange={(show_logo) => set({ show_logo })}
      />
      <Switch
        label="Tempel di awal video"
        checked={cover.first_frame}
        hint="Muncul sekejap di awal video."
        onChange={(first_frame) => set({ first_frame })}
      />
    </>
  );
}
