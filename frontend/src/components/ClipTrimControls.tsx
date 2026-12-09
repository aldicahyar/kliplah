import type { NormalizedPiece, TranscriptSentence } from "../lib/clipPreview";
import {
  clipDurationSec,
  durationWarning,
  nudgeBound,
  type TrimEdge,
  type TrimStep,
} from "../lib/clipTrim";

export interface ClipTrimControlsProps {
  pieces: NormalizedPiece[];
  sentences: TranscriptSentence[];
  durationSec: number | null;
  projectMinSec: number | null;
  projectMaxSec: number | null;
  onNudge: (edge: TrimEdge, step: TrimStep) => void;
  onReset: () => void;
  canReset: boolean;
  error: string | null;
}

function formatTrimTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const tenthsTotal = Math.round(clamped * 10);
  const tenths = tenthsTotal % 10;
  const totalSec = Math.floor(tenthsTotal / 10);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss},${tenths}`;
}

export function ClipTrimControls({
  pieces,
  sentences,
  durationSec,
  projectMinSec,
  projectMaxSec,
  onNudge,
  onReset,
  canReset,
  error,
}: ClipTrimControlsProps) {
  if (pieces.length === 0) return null;

  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  const totalSec = clipDurationSec(pieces);
  const roundedSec = Math.round(totalSec);
  const warning = durationWarning(totalSec, projectMinSec, projectMaxSec);

  const canDo = (edge: TrimEdge, step: TrimStep) =>
    nudgeBound(pieces, edge, step, sentences, { durationSec }) !== null;

  return (
    <div className="clip-trim-controls" role="group" aria-label="Batas klip">
      <div className="clip-trim-head">
        <span className="caps hook-picker-label">BATAS KLIP</span>
        <span className="tabular clip-trim-summary">
          {`${formatTrimTime(first.start)} - ${formatTrimTime(last.end)} · ${roundedSec} dtk`}
        </span>
      </div>

      <div className="clip-trim-row">
        <span className="caps clip-trim-edge">AWAL</span>
        <div className="clip-trim-buttons">
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Kurangi awal 1 kalimat"
            disabled={!canDo("start", "sentence-")}
            onClick={() => onNudge("start", "sentence-")}
          >
            -1 kalimat
          </button>
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Kurangi awal 0,5 detik"
            disabled={!canDo("start", "fine-")}
            onClick={() => onNudge("start", "fine-")}
          >
            -0,5
          </button>
          <span className="tabular clip-trim-time">{formatTrimTime(first.start)}</span>
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Tambah awal 0,5 detik"
            disabled={!canDo("start", "fine+")}
            onClick={() => onNudge("start", "fine+")}
          >
            +0,5
          </button>
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Tambah awal 1 kalimat"
            disabled={!canDo("start", "sentence+")}
            onClick={() => onNudge("start", "sentence+")}
          >
            +1 kalimat
          </button>
        </div>
      </div>

      <div className="clip-trim-row">
        <span className="caps clip-trim-edge">AKHIR</span>
        <div className="clip-trim-buttons">
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Kurangi akhir 1 kalimat"
            disabled={!canDo("end", "sentence-")}
            onClick={() => onNudge("end", "sentence-")}
          >
            -1 kalimat
          </button>
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Kurangi akhir 0,5 detik"
            disabled={!canDo("end", "fine-")}
            onClick={() => onNudge("end", "fine-")}
          >
            -0,5
          </button>
          <span className="tabular clip-trim-time">{formatTrimTime(last.end)}</span>
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Tambah akhir 0,5 detik"
            disabled={!canDo("end", "fine+")}
            onClick={() => onNudge("end", "fine+")}
          >
            +0,5
          </button>
          <button
            type="button"
            className="clip-trim-btn"
            aria-label="Tambah akhir 1 kalimat"
            disabled={!canDo("end", "sentence+")}
            onClick={() => onNudge("end", "sentence+")}
          >
            +1 kalimat
          </button>
        </div>
        {canReset ? (
          <button type="button" className="link-act is-sub clip-trim-reset" onClick={onReset}>
            Kembalikan
          </button>
        ) : null}
      </div>

      {warning ? <p className="key-footnote clip-trim-warning">{warning}</p> : null}
      {error ? (
        <p className="clip-hook-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
