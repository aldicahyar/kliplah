import { useEffect, useRef } from "react";
import { formatClock } from "../../lib/subtitleEdit";
import {
  AUDIO_STEP_S,
  SFX_END_MARGIN_S,
  soundKeyOf,
  VOLUME_MAX,
  type SfxItem,
} from "../audio/clipAudio";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { EditorAudioState } from "../audio/useEditorAudio";
import type { SoundAudition } from "../audio/useSoundAudition";
import { r3, type EditAction } from "../doc";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import { GestureSliderInput } from "./SliderField";

export interface SfxPropsView {
  sfx: SfxItem;
  clipDuration: number;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  onSelect: (s: Selection) => void;
  sounds?: SoundCatalog;
  editorAudio?: EditorAudioState;
  audition?: SoundAudition;
}

const DUPLICATE_OFFSET_S = 0.5;

export function SfxProps({
  sfx,
  clipDuration,
  locked,
  dispatch,
  preview,
  commit,
  onSelect,
  sounds,
  editorAudio,
  audition,
}: SfxPropsView) {
  const dragIdRef = useRef<string | null>(null);
  const soundKey = soundKeyOf(sfx.source, sfx.sound_id);
  const info = sounds?.find(soundKey) ?? null;
  const state = editorAudio?.stateOf(soundKey) ?? (sounds?.status === "ready" && !info ? "missing" : "ready");
  const isMissing = state === "missing";
  const isError = state === "error";
  const displayName = info?.name ?? sfx.sound_id;
  const maxStart = Math.max(0, r3(clipDuration - SFX_END_MARGIN_S));

  useEffect(() => {
    const clearDrag = () => {
      dragIdRef.current = null;
    };
    window.addEventListener("pointerup", clearDrag);
    window.addEventListener("pointercancel", clearDrag);
    return () => {
      window.removeEventListener("pointerup", clearDrag);
      window.removeEventListener("pointercancel", clearDrag);
    };
  }, []);

  const nudgeStart = (delta: number) => {
    if (locked || isMissing) return;
    const next = r3(Math.max(0, Math.min(maxStart, sfx.start + delta)));
    if (next === sfx.start) return;
    dispatch({ type: "updateSfx", id: sfx.id, patch: { start: next } });
  };

  const handleDuplicate = () => {
    if (locked || isMissing) return;
    const newId = nextOverlayId();
    const start = r3(Math.min(maxStart, sfx.start + DUPLICATE_OFFSET_S));
    dispatch({ type: "duplicateSfx", id: sfx.id, newId, start });
    onSelect({ kind: "sfx", id: newId });
  };

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Efek suara</h2>
      <div className="editor-props-time-row">
        <strong>{isMissing ? "Berkas tidak ditemukan" : displayName}</strong>
        {sfx.auto ? <span className="key-footnote">otomatis</span> : null}
      </div>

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

      <div className="editor-props-time-row">
        <span>Mulai</span>
        <div className="editor-props-nudges">
          <button
            type="button"
            className="editor-btn"
            aria-label="Kurangi mulai 0,1 detik"
            disabled={locked || isMissing || sfx.start <= 0}
            onClick={() => nudgeStart(-AUDIO_STEP_S)}
          >
            -0,1
          </button>
          <span className="tabular">{formatClock(sfx.start)}</span>
          <button
            type="button"
            className="editor-btn"
            aria-label="Tambah mulai 0,1 detik"
            disabled={locked || isMissing || sfx.start >= maxStart}
            onClick={() => nudgeStart(AUDIO_STEP_S)}
          >
            +0,1
          </button>
        </div>
      </div>

      <label className="editor-field">
        <span>Volume efek ini</span>
        <div
          className="editor-slider-with-num"
          onPointerDownCapture={() => {
            if (!locked && !isMissing) dragIdRef.current = sfx.id;
          }}
        >
          <GestureSliderInput
            aria-label="Volume efek ini"
            min={0}
            max={VOLUME_MAX}
            step={1}
            value={sfx.volume}
            disabled={locked || isMissing}
            onPreviewValue={(val) =>
              preview({
                type: "updateSfx",
                id: dragIdRef.current ?? sfx.id,
                patch: { volume: val },
              })
            }
            onCommit={() => {
              dragIdRef.current = null;
              commit();
            }}
          />
          <span className="tabular">{`${sfx.volume}%`}</span>
        </div>
      </label>

      <div className="editor-audio-props-actions">
        <button
          type="button"
          className="editor-btn"
          disabled={locked || isMissing || !info || !audition}
          onClick={() => {
            if (info && audition) audition.toggle(info);
          }}
        >
          {audition && info && audition.playingKey === info.key ? "Hentikan" : "Dengar"}
        </button>
        <button
          type="button"
          className="editor-btn"
          disabled={locked || isMissing}
          onClick={handleDuplicate}
        >
          Gandakan
        </button>
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => {
            dispatch({ type: "removeSfx", id: sfx.id });
            onSelect(null);
          }}
        >
          Hapus
        </button>
      </div>
    </div>
  );
}
