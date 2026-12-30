import { AUDIO_MIX_TABLE } from "../../audio/clipAudio";
import { GestureSliderInput } from "../../properties/SliderField";

export interface VolumeSliderProps {
  label: string;
  value: number;
  onChange: (volume: number) => void;
  onCommit: () => void;
}

export function VolumeSlider({ label, value, onChange, onCommit }: VolumeSliderProps) {
  return (
    <div className="editor-field">
      <span aria-hidden="true">{`${label} (${value}%)`}</span>
      <GestureSliderInput
        aria-label={label}
        min={0}
        max={AUDIO_MIX_TABLE.limits.volume_max}
        step={1}
        value={value}
        onPreviewValue={(volume) => onChange(Math.round(volume))}
        onCommit={onCommit}
      />
    </div>
  );
}
