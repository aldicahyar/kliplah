import { memo } from "react";
import type { PlayerPrefs } from "../../lib/playerPrefs";

export interface MonitorVolumeProps {
  prefs: PlayerPrefs;
  onUpdate: (next: PlayerPrefs) => void;
}

const PCT_MAX = 100;

function IconVolumeOn() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M2 5h2.5L7.5 2.5v9L4.5 9H2z" />
      <path d="M9.8 4.8a3.2 3.2 0 0 1 0 4.4M11.6 3a5.6 5.6 0 0 1 0 8" />
    </svg>
  );
}

function IconVolumeMuted() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M2 5h2.5L7.5 2.5v9L4.5 9H2z" />
      <path d="M10 5l3 4M13 5l-3 4" />
    </svg>
  );
}

/**
 * Shared monitor volume control in the editor transport bar.
 * Writes the same `PlayerPrefs` (volume/muted) used by the Review Queue without changing `rate`.
 */
export const MonitorVolume = memo(function MonitorVolume({ prefs, onUpdate }: MonitorVolumeProps) {
  const pct = Math.round(prefs.volume * PCT_MAX);
  return (
    <div className="editor-monitor-volume">
      <button
        type="button"
        className={`editor-btn editor-icon-btn${prefs.muted ? " is-active" : ""}`}
        aria-label={prefs.muted ? "Bunyikan" : "Bisukan"}
        aria-pressed={prefs.muted}
        title={prefs.muted ? "Bunyikan" : "Bisukan"}
        onClick={() => onUpdate({ ...prefs, muted: !prefs.muted })}
      >
        {prefs.muted ? <IconVolumeMuted /> : <IconVolumeOn />}
      </button>
      <input
        type="range"
        min={0}
        max={PCT_MAX}
        step={1}
        value={prefs.muted ? 0 : pct}
        aria-label="Volume dengar (tidak ikut ke video)"
        onChange={(e) => {
          const nextVol = Math.max(0, Math.min(1, Number(e.target.value) / PCT_MAX));
          onUpdate({ ...prefs, volume: nextVol, muted: nextVol === 0 });
        }}
      />
      <span className="editor-monitor-volume-label">Volume dengar (tidak ikut ke video)</span>
    </div>
  );
});
