import { autoLevelBoost, quietPartsUnder, type QuietState } from "../audio/autoLevel";
import type { MusicTrack } from "../audio/clipAudio";
import { HintedSwitch } from "../library/cover/HintedSwitch";

export interface AutoLevelFieldProps {
  music: MusicTrack;
  voiceVolume: number;
  musicVolume: number;
  clipDuration: number;
  quiet: QuietState;
  disabled: boolean;
  onChange: (on: boolean) => void;
}

function describeLevel({
  music,
  voiceVolume,
  musicVolume,
  clipDuration,
  quiet,
}: Omit<AutoLevelFieldProps, "disabled" | "onChange">): string {
  if (voiceVolume === 0) return "Suara asli dimatikan, jadi musiknya rata.";
  if (musicVolume === 0) return "Volume musik 0%, jadi musiknya tidak terdengar.";
  if (autoLevelBoost(musicVolume) === 1) return "Volume musik sudah penuh, jadi musiknya rata.";
  if (quiet.status === "loading") return "Memeriksa suara klip...";
  if (quiet.status === "error") return "Suara klip belum terperiksa, jadi musik diputar rata di sini.";
  if (quiet.parts.length === 0) return "Klip ini tidak punya bagian sepi, jadi musiknya rata.";
  const heard = quietPartsUnder(music, quiet.parts, clipDuration).length;
  if (heard === 0) return "Musik ini tidak melewati bagian sepi, jadi musiknya rata.";
  return `Musik naik di ${heard} bagian yang sepi.`;
}

/** The switch for music that rises in the quiet parts, and what it does in this clip. */
export function AutoLevelField({ disabled, onChange, ...level }: AutoLevelFieldProps) {
  const { music, voiceVolume, quiet } = level;
  return (
    <div className="editor-audio-auto-level">
      <HintedSwitch
        label="Naik otomatis saat sepi"
        checked={music.auto_level}
        disabled={disabled}
        onChange={onChange}
      />
      {music.auto_level ? (
        <p className="key-footnote" role="status">
          {describeLevel(level)}
        </p>
      ) : null}
      {music.auto_level && voiceVolume > 0 && quiet.status === "error" ? (
        <button type="button" className="editor-btn" onClick={quiet.retry}>
          Coba lagi
        </button>
      ) : null}
    </div>
  );
}
