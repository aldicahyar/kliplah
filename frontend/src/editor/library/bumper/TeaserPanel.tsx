import { useEffect, useState } from "react";
import type { ClipPiece } from "../../../api/clips";
import { formatSeconds } from "../../audio/audioUi";
import { BUMPER_TABLE, momentAt, teaserStart, wholeTenths, type TeaserBumper } from "../../bumper/bumperDoc";
import { GestureSliderInput } from "../../properties/SliderField";
import type { BumperEdit } from "./bumperEdit";

const { limits, defaults } = BUMPER_TABLE;

/** The player reports its time in steps; anything further past the end is a jump by the user. */
const OVERSHOOT_S = 0.5;

export interface PlayerLink {
  playerTime: number;
  playing: boolean;
  /** Plays the clip from a second of it. */
  playFrom: (at: number) => void;
  pause: () => void;
}

/** Plays a part of the clip and stops at its end, unless the user took over in the meantime. */
function usePlayPart({ playerTime, playing, playFrom, pause }: PlayerLink) {
  const [part, setPart] = useState<{ start: number; end: number; reached: boolean } | null>(null);
  useEffect(() => {
    if (part === null) return;
    const { start, end, reached } = part;
    if (!reached) {
      // Until the player has jumped there, its time says nothing about this part.
      if (playing && playerTime >= start && playerTime < end) setPart({ start, end, reached: true });
    } else if (!playing) {
      setPart(null);
    } else if (playerTime >= end) {
      setPart(null);
      if (playerTime < end + OVERSHOOT_S) pause();
    }
  }, [part, playing, playerTime, pause]);
  return (start: number, length: number) => {
    setPart({ start, end: start + length, reached: false });
    playFrom(start);
  };
}

export interface TeaserPanelProps extends BumperEdit, PlayerLink {
  teaser: TeaserBumper | null;
  pieces: ClipPiece[];
  clipS: number;
}

export function TeaserPanel(props: TeaserPanelProps) {
  const { teaser, pieces, clipS, playerTime, position, dispatch, preview, commit } = props;
  const playPart = usePlayPart(props);
  const start = teaser && teaserStart(teaser, pieces);
  const lastStart = teaser ? Math.max(0, Math.round((clipS - teaser.duration) * 1000) / 1000) : 0;

  const startAtPlayer = () => {
    const duration = teaser?.duration ?? Math.min(defaults.duration.intro, limits.intro[1]);
    const fitting = Math.min(duration, wholeTenths(clipS));
    // At the very end of the clip there is nothing left to show, so the teaser takes its last seconds.
    const moment = momentAt(Math.min(playerTime, Math.max(0, clipS - fitting)), pieces);
    if (moment === null) return;
    dispatch({
      type: "setBumper", position, bumper: { kind: "cuplikan", duration: fitting, transition: teaser?.transition ?? "fade", ...moment },
    });
  };

  return (
    <>
      <p className="key-footnote">Putar klip ke momen yang menarik, lalu tekan tombol di bawah.</p>
      <button type="button" className="editor-btn" onClick={startAtPlayer}>
        Mulai dari posisi pemutar
      </button>
      {teaser && start === null ? (
        <p className="editor-field-error" role="status">
          Momen cuplikan sudah terpangkas dari klip. Pilih lagi.
        </p>
      ) : null}
      {teaser ? (
        <>
          <div className="editor-field">
            <span aria-hidden="true">{start === null ? "Mulai cuplikan" : `Mulai cuplikan (${formatSeconds(start)})`}</span>
            <GestureSliderInput
              aria-label="Mulai cuplikan"
              min={0}
              max={lastStart}
              step={limits.step}
              value={start ?? 0}
              disabled={start === null}
              onPreviewValue={(at) => {
                const moment = momentAt(at, pieces);
                if (moment) preview({ type: "patchBumper", position, patch: { kind: "cuplikan", ...moment } });
              }}
              onCommit={commit}
            />
          </div>
          <button
            type="button"
            className="editor-btn"
            disabled={start === null}
            onClick={() => {
              if (start !== null) playPart(start, teaser.duration);
            }}
          >
            Putar cuplikan
          </button>
        </>
      ) : null}
    </>
  );
}
