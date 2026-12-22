import { AUDIO_SFX_MIME, encodeSfxDrag, formatSeconds } from "../audio/audioUi";
import type { SoundInfo } from "../audio/soundCatalog";

export interface AudioRowProps {
  sound: SoundInfo;
  kind: "music" | "sfx";
  playing: boolean;
  locked: boolean;
  canDelete: boolean;
  confirmingDelete: boolean;
  addDisabled?: boolean;
  actionLabel: string;
  onTogglePlay: (sound: SoundInfo) => void;
  onPrimaryAction: (sound: SoundInfo) => void;
  onRequestDelete: (id: string | null) => void;
  onConfirmDelete: (id: string) => void;
}

function IconPlaySmall() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
      <path d="M2 1.5L8.5 5 2 8.5z" />
    </svg>
  );
}

function IconStopSmall() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
      <rect x="2" y="2" width="6" height="6" />
    </svg>
  );
}

export function AudioRow({
  sound,
  kind,
  playing,
  locked,
  canDelete,
  confirmingDelete,
  addDisabled = false,
  actionLabel,
  onTogglePlay,
  onPrimaryAction,
  onRequestDelete,
  onConfirmDelete,
}: AudioRowProps) {
  const draggable = kind === "sfx" && !locked && !addDisabled;
  return (
    <div
      className="editor-audio-row-wrap"
      draggable={draggable}
      onDragStart={(e) => {
        if (!draggable || !e.dataTransfer) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(AUDIO_SFX_MIME, encodeSfxDrag(sound));
      }}
    >
      <div className="editor-audio-row">
        <button
          type="button"
          className={`editor-audio-play${playing ? " is-active" : ""}`}
          aria-label={`${playing ? "Hentikan" : "Dengar"} ${sound.name}`}
          aria-pressed={playing}
          onClick={() => onTogglePlay(sound)}
        >
          {playing ? <IconStopSmall /> : <IconPlaySmall />}
        </button>
        <div className="editor-audio-meta">
          <span className="editor-audio-name" title={sound.name}>
            {sound.name}
          </span>
          <span className="editor-audio-dur tabular">{formatSeconds(sound.duration)}</span>
        </div>
        <div className="editor-audio-actions">
          <button
            type="button"
            className="editor-btn"
            aria-label={`${actionLabel} ${sound.name}`}
            disabled={locked || addDisabled}
            onClick={() => onPrimaryAction(sound)}
          >
            {actionLabel}
          </button>
          {canDelete && !confirmingDelete ? (
            <button
              type="button"
              className="editor-btn"
              aria-label={`Hapus ${sound.name}`}
              disabled={locked}
              onClick={() => onRequestDelete(sound.id)}
            >
              Hapus
            </button>
          ) : null}
        </div>
      </div>

      {confirmingDelete ? (
        <div className="editor-audio-confirm">
          <p className="key-footnote">
            Hapus dari pustaka? Klip yang sudah memakainya tidak berubah.
          </p>
          <div className="editor-lib-actions">
            <button
              type="button"
              className="editor-btn"
              disabled={locked}
              onClick={() => onConfirmDelete(sound.id)}
            >
              Ya, hapus
            </button>
            <button
              type="button"
              className="editor-btn"
              disabled={locked}
              onClick={() => onRequestDelete(null)}
            >
              Batal
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
