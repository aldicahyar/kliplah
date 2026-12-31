import { useMemo } from "react";
import type { QuietState } from "../audio/autoLevel";
import { formatSeconds } from "../audio/audioUi";
import {
  AUDIO_STEP_S,
  FADE_MAX_S,
  musicEnd,
  SONG_MIN_LEFT_S,
  soundKeyOf,
  VOLUME_MAX,
  type MusicTrack,
} from "../audio/clipAudio";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { EditorAudioState } from "../audio/useEditorAudio";
import { wavePath } from "../audio/waveform";
import type { EditAction } from "../doc";
import type { Selection } from "../selection";
import { AutoLevelField } from "./AutoLevelField";
import { GestureSliderInput } from "./SliderField";

export interface MusicPropsView {
  music: MusicTrack;
  musicVolume: number;
  voiceVolume?: number;
  clipDuration: number;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  onSelect: (s: Selection) => void;
  onCopyMusic?: () => void;
  sounds?: SoundCatalog;
  editorAudio?: EditorAudioState;
  quiet?: QuietState;
}

const SONG_WAVE_W = 240;
const SONG_WAVE_H = 44;

export function MusicProps({
  music,
  musicVolume,
  voiceVolume = VOLUME_MAX,
  clipDuration,
  locked,
  dispatch,
  preview,
  commit,
  onSelect,
  onCopyMusic,
  sounds,
  editorAudio,
  quiet,
}: MusicPropsView) {
  const soundKey = soundKeyOf("music", music.asset_id);
  const info = sounds?.find(soundKey) ?? null;
  const state = editorAudio?.stateOf(soundKey) ?? (sounds?.status === "ready" && !info ? "missing" : "ready");
  const isMissing = state === "missing";
  const isError = state === "error";
  const songDur = info?.duration ?? 0;
  const maxOffset = Math.max(0, Math.round((songDur - SONG_MIN_LEFT_S) * 10) / 10);
  const needed = Math.max(0, musicEnd(music, clipDuration) - music.start);
  const willLoop = songDur > 0 && songDur - music.offset < needed - 0.001;

  const peaks = editorAudio?.peaksOf(soundKey) ?? null;
  const fullPath = useMemo(
    () => (peaks && peaks.length > 0 && state === "ready" ? wavePath(peaks, SONG_WAVE_W, SONG_WAVE_H) : ""),
    [peaks, state],
  );
  const dimWidth = songDur > 0 ? Math.max(0, Math.min(SONG_WAVE_W, (music.offset / songDur) * SONG_WAVE_W)) : 0;

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Musik</h2>
      <div className="editor-props-time-row">
        <strong>{isMissing ? "Berkas tidak ditemukan" : (info?.name ?? "Musik")}</strong>
        {!isMissing && songDur > 0 ? <span className="tabular key-footnote">{formatSeconds(songDur)}</span> : null}
      </div>

      {willLoop && !isMissing ? <p className="key-footnote">berulang otomatis</p> : null}

      {isMissing ? (
        <p className="editor-field-error" role="status">
          Berkas suara tidak ditemukan. Hapus atau ganti.
        </p>
      ) : null}

      {isError ? (
        <div className="editor-audio-error" role="status">
          <p className="editor-field-error">Gagal memuat suara</p>
          {editorAudio ? (
            <button type="button" className="editor-btn" onClick={editorAudio.retry}>
              Coba lagi
            </button>
          ) : null}
        </div>
      ) : null}

      <svg
        className="editor-audio-song-wave"
        viewBox={`0 0 ${SONG_WAVE_W} ${SONG_WAVE_H}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {fullPath ? <path className="editor-audio-wave-path" d={fullPath} /> : null}
        {dimWidth > 0 ? (
          <rect
            x={0}
            y={0}
            width={dimWidth}
            height={SONG_WAVE_H}
            fill="var(--surface-main)"
            opacity={0.7}
          />
        ) : null}
      </svg>

      <label className="editor-field">
        <span>Mulai dari bagian lagu</span>
        <div className="editor-slider-with-num">
          <GestureSliderInput
            aria-label="Mulai dari bagian lagu"
            min={0}
            max={maxOffset}
            step={AUDIO_STEP_S}
            value={Math.min(maxOffset, music.offset)}
            disabled={locked || isMissing || maxOffset <= 0}
            onPreviewValue={(val) =>
              preview({ type: "updateMusic", patch: { offset: val } })
            }
            onCommit={() => commit()}
          />
          <span className="tabular">{formatSeconds(music.offset)}</span>
        </div>
      </label>

      <label className="editor-field">
        <span>Volume musik</span>
        <div className="editor-slider-with-num">
          <GestureSliderInput
            aria-label="Volume musik"
            min={0}
            max={VOLUME_MAX}
            step={1}
            value={musicVolume}
            disabled={locked || isMissing}
            onPreviewValue={(val) =>
              preview({ type: "setAudioVolume", target: "music", value: val })
            }
            onCommit={() => commit()}
          />
          <span className="tabular">{`${musicVolume}%`}</span>
        </div>
      </label>

      {quiet ? (
        <AutoLevelField
          music={music}
          voiceVolume={voiceVolume}
          musicVolume={musicVolume}
          clipDuration={clipDuration}
          quiet={quiet}
          disabled={locked || isMissing}
          onChange={(value) => dispatch({ type: "setMusicAutoLevel", value })}
        />
      ) : null}

      <label className="editor-field">
        <span>Fade masuk</span>
        <div className="editor-slider-with-num">
          <GestureSliderInput
            aria-label="Fade masuk"
            min={0}
            max={FADE_MAX_S}
            step={AUDIO_STEP_S}
            value={music.fade_in}
            disabled={locked || isMissing}
            onPreviewValue={(val) =>
              preview({ type: "updateMusic", patch: { fade_in: val } })
            }
            onCommit={() => commit()}
          />
          <span className="tabular">{formatSeconds(music.fade_in)}</span>
        </div>
      </label>

      <label className="editor-field">
        <span>Fade keluar</span>
        <div className="editor-slider-with-num">
          <GestureSliderInput
            aria-label="Fade keluar"
            min={0}
            max={FADE_MAX_S}
            step={AUDIO_STEP_S}
            value={music.fade_out}
            disabled={locked || isMissing}
            onPreviewValue={(val) =>
              preview({ type: "updateMusic", patch: { fade_out: val } })
            }
            onCommit={() => commit()}
          />
          <span className="tabular">{formatSeconds(music.fade_out)}</span>
        </div>
      </label>

      <div className="editor-audio-props-actions">
        <button
          type="button"
          className="editor-btn"
          disabled={locked || isMissing}
          onClick={() => dispatch({ type: "fitMusic" })}
        >
          Sepanjang klip
        </button>
        {onCopyMusic ? (
          <button
            type="button"
            className="editor-btn"
            disabled={locked || isMissing}
            onClick={onCopyMusic}
          >
            Pakai di klip lain
          </button>
        ) : null}
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => {
            dispatch({ type: "removeMusic" });
            onSelect(null);
          }}
        >
          Hapus
        </button>
      </div>
    </div>
  );
}
