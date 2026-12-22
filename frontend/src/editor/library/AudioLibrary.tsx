import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { ApiError } from "../../api/client";
import { hideAsset, SYSTEM_KEYS } from "../../api/system";
import { AUDIO_MIX_TABLE, MAX_SFX } from "../audio/clipAudio";
import type { SoundCatalog, SoundInfo } from "../audio/soundCatalog";
import type { SoundAudition } from "../audio/useSoundAudition";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import { AudioRow } from "./AudioRow";
import { AutoSfxBox } from "./AutoSfxBox";
import { useAudioUpload } from "./useAudioUpload";

export interface AudioLibraryProps {
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  playerTime: number;
  dispatch: (action: EditAction) => void;
  onSelect: (sel: Selection) => void;
  sounds: SoundCatalog;
  audition: SoundAudition;
  autoSfxSlot?: ReactNode;
}

type AudioSubTab = "sfx" | "music";

const ACCEPT_AUDIO = AUDIO_MIX_TABLE.upload.extensions.map((ext) => `.${ext}`).join(",");

export function AudioLibrary({
  doc,
  ctx,
  locked,
  playerTime,
  dispatch,
  onSelect,
  sounds,
  audition,
  autoSfxSlot,
}: AudioLibraryProps) {
  const queryClient = useQueryClient();
  const [subTab, setSubTab] = useState<AudioSubTab>("sfx");
  const [query, setQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const sfxUpload = useAudioUpload("sfx");
  const musicUpload = useAudioUpload("music");
  const uploader = subTab === "sfx" ? sfxUpload : musicUpload;

  const atSfxCap = doc.audio.sfx.length >= MAX_SFX;
  const hasMusic = doc.audio.music !== null;
  const needle = query.trim().toLowerCase();

  const visible = sounds.list.filter((s) => !s.hidden && s.kind === subTab);
  const matches = (s: SoundInfo) => !needle || s.name.toLowerCase().includes(needle);
  const uploads = visible.filter((s) => s.source === "asset");
  const builtins = subTab === "sfx" ? visible.filter((s) => s.source === "builtin") : [];
  const filteredUploads = uploads.filter(matches);
  const filteredBuiltins = builtins.filter(matches);

  const handleAddSfx = (sound: SoundInfo) => {
    if (locked || atSfxCap) return;
    const id = nextOverlayId();
    dispatch({
      type: "addSfx",
      id,
      source: sound.source,
      soundId: sound.id,
      t: playerTime,
    });
    onSelect({ kind: "sfx", id });
  };

  const handleSetMusic = (sound: SoundInfo) => {
    if (locked) return;
    dispatch({ type: "setMusic", assetId: sound.id });
    onSelect({ kind: "music" });
  };

  const handleConfirmDelete = async (id: string) => {
    if (locked) return;
    setDeleteError(null);
    try {
      await hideAsset(id);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.audioAssets(subTab, true) });
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : "Gagal menghapus audio.");
    }
  };

  const uploadLabel =
    uploader.progress !== null
      ? `Mengunggah ${uploader.progress.done} dari ${uploader.progress.total}...`
      : subTab === "sfx"
        ? "+ Unggah efek suara"
        : "+ Unggah musik";

  const uploadAria = subTab === "sfx" ? "Unggah efek suara" : "Unggah musik";

  return (
    <div className="editor-lib-section editor-audio-lib">
      <div className="editor-audio-subtabs" role="tablist" aria-label="Jenis audio">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "sfx"}
          className={`editor-btn${subTab === "sfx" ? " is-active" : ""}`}
          onClick={() => {
            setSubTab("sfx");
            setConfirmDeleteId(null);
            setDeleteError(null);
          }}
        >
          Efek suara
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "music"}
          className={`editor-btn${subTab === "music" ? " is-active" : ""}`}
          onClick={() => {
            setSubTab("music");
            setConfirmDeleteId(null);
            setDeleteError(null);
          }}
        >
          Musik
        </button>
      </div>

      <label className="editor-field">
        <span className="sr-only">Cari nama</span>
        <input
          type="search"
          className="editor-input editor-audio-search"
          aria-label="Cari nama"
          placeholder="Cari nama"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>

      <div className="editor-audio-upload">
        <label className={`editor-btn editor-audio-upload-btn${locked || uploader.progress !== null ? " is-disabled" : ""}`}>
          <span>{uploadLabel}</span>
          <input
            type="file"
            multiple
            accept={ACCEPT_AUDIO}
            aria-label={uploadAria}
            className="sr-only"
            disabled={locked || uploader.progress !== null}
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              if (list.length > 0 && !locked) {
                void uploader.upload(list);
              }
            }}
          />
        </label>
        <p className="key-footnote">
          Bisa pilih banyak berkas sekaligus. Pastikan Anda berhak memakainya.
        </p>
        {uploader.added > 0 ? (
          <p className="editor-audio-status" role="status">
            {`${uploader.added} berkas ditambahkan.`}
          </p>
        ) : null}
        {uploader.failures.map((f, idx) => (
          <p key={`${f.name}-${idx}`} className="editor-field-error" role="alert">
            {`${f.name}: ${f.message}`}
          </p>
        ))}
        {deleteError ? (
          <p className="editor-field-error" role="alert">
            {deleteError}
          </p>
        ) : null}
      </div>

      {subTab === "sfx" ? (
        autoSfxSlot ?? (
          <AutoSfxBox
            doc={doc}
            ctx={ctx}
            locked={locked}
            sounds={sounds}
            dispatch={dispatch}
          />
        )
      ) : null}

      {subTab === "sfx" && atSfxCap ? (
        <p className="editor-field-error" role="status">
          Batas 60 efek suara per klip.
        </p>
      ) : null}

      {sounds.status === "loading" ? (
        <p className="key-footnote" role="status">
          Memuat pustaka audio...
        </p>
      ) : sounds.status === "error" ? (
        <div className="editor-audio-error" role="alert">
          <p className="editor-field-error">Gagal memuat pustaka audio.</p>
          <button type="button" className="editor-btn" onClick={sounds.retry}>
            Coba lagi
          </button>
        </div>
      ) : needle && filteredUploads.length === 0 && filteredBuiltins.length === 0 ? (
        <p className="key-footnote">Tidak ada yang cocok.</p>
      ) : (
        <>
          <div className="editor-audio-group">
            <h3 className="editor-lib-heading caps">UNGGAHAN SAYA</h3>
            {filteredUploads.length === 0 ? (
              <p className="key-footnote">{needle ? "Tidak ada yang cocok." : "Belum ada unggahan."}</p>
            ) : (
              <div className="editor-audio-list">
                {filteredUploads.map((sound) => (
                  <AudioRow
                    key={sound.key}
                    sound={sound}
                    kind={subTab}
                    playing={audition.playingKey === sound.key}
                    locked={locked}
                    canDelete={true}
                    confirmingDelete={confirmDeleteId === sound.id}
                    addDisabled={subTab === "sfx" && atSfxCap}
                    actionLabel={subTab === "sfx" ? "Tambah" : hasMusic ? "Ganti" : "Pakai"}
                    onTogglePlay={audition.toggle}
                    onPrimaryAction={subTab === "sfx" ? handleAddSfx : handleSetMusic}
                    onRequestDelete={setConfirmDeleteId}
                    onConfirmDelete={(id) => void handleConfirmDelete(id)}
                  />
                ))}
              </div>
            )}
          </div>

          {subTab === "sfx" ? (
            <div className="editor-audio-group">
              <h3 className="editor-lib-heading caps">BAWAAN</h3>
              {filteredBuiltins.length === 0 ? (
                <p className="key-footnote">Tidak ada yang cocok.</p>
              ) : (
                <div className="editor-audio-list">
                  {filteredBuiltins.map((sound) => (
                    <AudioRow
                      key={sound.key}
                      sound={sound}
                      kind="sfx"
                      playing={audition.playingKey === sound.key}
                      locked={locked}
                      canDelete={false}
                      confirmingDelete={false}
                      addDisabled={atSfxCap}
                      actionLabel="Tambah"
                      onTogglePlay={audition.toggle}
                      onPrimaryAction={handleAddSfx}
                      onRequestDelete={setConfirmDeleteId}
                      onConfirmDelete={() => {}}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
