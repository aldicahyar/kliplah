import { useId, useState } from "react";
import { AUDIO_MIX_TABLE } from "../../audio/clipAudio";
import type { SoundCatalog, SoundInfo } from "../../audio/soundCatalog";
import type { SoundAudition } from "../../audio/useSoundAudition";
import type { CardBumper } from "../../bumper/bumperDoc";
import { AudioRow } from "../AudioRow";
import type { BumperEdit } from "./bumperEdit";
import { VolumeSlider } from "./VolumeSlider";

const FULL_VOLUME = AUDIO_MIX_TABLE.defaults.sfx_item_volume;

export interface CardSoundProps extends BumperEdit {
  card: CardBumper;
  locked: boolean;
  sounds: SoundCatalog;
  audition: SoundAudition;
}

export function CardSound({ card, locked, sounds, audition, position, dispatch, preview, commit }: CardSoundProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const sound = card.sound ?? null;
  const usedKey = sound && `${sound.source}:${sound.sound_id}`;
  const effects = sounds.list.filter((item) => item.kind === "sfx");
  const used = effects.find((item) => item.key === usedKey);
  const missing = sounds.status === "ready" ? "tidak ada di daftar" : null;
  const name = used?.name ?? missing;
  const set = (next: CardBumper["sound"]) =>
    dispatch({ type: "patchBumper", position, patch: { kind: "kartu", sound: next } });
  const use = ({ source, id }: SoundInfo) =>
    set({ source, sound_id: id, volume: sound?.volume ?? FULL_VOLUME });

  return (
    <>
      <h3 className="editor-lib-subheading caps">Suara</h3>
      {sound && name ? <p className="key-footnote">{`Suara: ${name}`}</p> : null}
      <div className="cover-words">
        <button
          type="button"
          className={`editor-btn${sound === null ? " is-active" : ""}`}
          aria-pressed={sound === null}
          onClick={() => set(null)}
        >
          Tanpa suara
        </button>
        <button
          type="button"
          className="editor-btn"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((was) => !was)}
        >
          Pilih suara
        </button>
      </div>
      <div id={listId} className="bumper-sounds" hidden={!open}>
        {sounds.status === "loading" ? <p className="key-footnote">Memuat suara...</p> : null}
        {sounds.status === "error" ? (
          <p className="editor-field-error" role="alert">
            Daftar suara gagal dimuat.{" "}
            <button type="button" className="editor-btn" onClick={sounds.retry}>
              Coba lagi
            </button>
          </p>
        ) : null}
        {open
          ? effects.filter((item) => !item.hidden).map((item) => (
              <AudioRow
                key={item.key}
                sound={item}
                kind="sfx"
                playing={audition.playingKey === item.key}
                locked={locked}
                canDelete={false}
                confirmingDelete={false}
                actionLabel={item.key === usedKey ? "Dipakai" : "Pakai"}
                onTogglePlay={audition.toggle}
                onPrimaryAction={use}
                onRequestDelete={() => {}}
                onConfirmDelete={() => {}}
              />
            ))
          : null}
      </div>
      {sound ? (
        <VolumeSlider
          label="Volume suara"
          value={sound.volume}
          onChange={(volume) =>
            preview({ type: "patchBumper", position, patch: { kind: "kartu", sound: { ...sound, volume } } })
          }
          onCommit={commit}
        />
      ) : null}
    </>
  );
}
