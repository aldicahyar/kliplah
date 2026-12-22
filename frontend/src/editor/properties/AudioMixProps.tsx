import { VOLUME_MAX, type ClipAudio } from "../audio/clipAudio";
import type { EditAction } from "../doc";
import { GestureSliderInput } from "./SliderField";

export interface AudioMixPropsView {
  audio: ClipAudio;
  locked: boolean;
  preview?: (a: EditAction) => void;
  commit?: () => void;
  voiceLoudnessError?: boolean;
  onRetryVoiceLoudness?: () => void;
}

const SLIDERS: ReadonlyArray<{ target: "voice" | "music" | "sfx"; label: string; field: "voice_volume" | "music_volume" | "sfx_volume" }> = [
  { target: "voice", label: "Suara asli", field: "voice_volume" },
  { target: "music", label: "Musik", field: "music_volume" },
  { target: "sfx", label: "Efek suara", field: "sfx_volume" },
];

/**
 * Mix volume sliders shown in ClipProps (Summary panel) when nothing is selected.
 */
export function AudioMixProps({
  audio,
  locked,
  preview,
  commit,
  voiceLoudnessError = false,
  onRetryVoiceLoudness,
}: AudioMixPropsView) {
  return (
    <div className="editor-audio-props-section">
      <h3 className="editor-lib-heading caps">Volume</h3>
      {SLIDERS.map(({ target, label, field }) => (
        <label key={target} className="editor-field">
          <span>{label}</span>
          <div className="editor-slider-with-num">
            <GestureSliderInput
              aria-label={label}
              min={0}
              max={VOLUME_MAX}
              step={1}
              value={audio[field]}
              disabled={locked}
              onPreviewValue={(val) =>
                preview?.({ type: "setAudioVolume", target, value: val })
              }
              onCommit={() => commit?.()}
            />
            <span className="tabular">{`${audio[field]}%`}</span>
          </div>
        </label>
      ))}
      <p className="key-footnote">Ikut ke video hasil render. Perubahan langsung terdengar.</p>
      {voiceLoudnessError ? (
        <div className="editor-audio-error" role="status">
          <p className="key-footnote">
            Keras suara asli belum terukur; perbandingan di editor bisa sedikit berbeda.
          </p>
          {onRetryVoiceLoudness ? (
            <button type="button" className="editor-btn" onClick={onRetryVoiceLoudness}>
              Coba lagi
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
