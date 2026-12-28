import { useState } from "react";
import { planAutoSfx, type Density } from "../audio/autoSfx";
import { AUDIO_MIX_TABLE } from "../audio/clipAudio";
import type { SoundCatalog } from "../audio/soundCatalog";
import { lineCaptionLanguage } from "../captionLanguage";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { nextOverlayId } from "../ids";
import { useNotice } from "../../components/notice/NoticeProvider";

export interface AutoSfxBoxProps {
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  sounds: SoundCatalog;
  dispatch: (action: EditAction) => void;
}

const DENSITIES: ReadonlyArray<{ id: Density; label: string }> = [
  { id: "jarang", label: "Jarang" },
  { id: "sedang", label: "Sedang" },
  { id: "ramai", label: "Ramai" },
];

export function AutoSfxBox({ doc, ctx, locked, sounds, dispatch }: AutoSfxBoxProps) {
  const [density, setDensity] = useState<Density>(
    AUDIO_MIX_TABLE.auto.default_density as Density,
  );
  const [message, setMessage] = useState<string | null>(null);
  const { pushNotice } = useNotice();

  const hasAuto = doc.audio.sfx.some((s) => s.auto);
  const hookCfg = doc.style.hook as Record<string, unknown> | undefined;
  const hookEnabled = hookCfg?.enabled !== false;

  const handlePlace = () => {
    if (locked) return;
    const manual = doc.audio.sfx.filter((s) => !s.auto);
    const { items, candidates } = planAutoSfx({
      lines: doc.subtitles,
      hookText: doc.hook_text,
      hookEnabled,
      density,
      manual,
      duration: ctx.duration,
      languageOf: (line) => lineCaptionLanguage(line, doc.style, ctx),
      available: (soundId) => sounds.find(`builtin:${soundId}`) !== null,
      newId: nextOverlayId,
    });
    if (items.length === 0) {
      setMessage(
        candidates === 0
          ? "Tidak ada angka atau kata hook yang cocok di klip ini."
          : "Tidak ada tempat kosong untuk kepadatan ini. Pilih yang lebih ramai atau hapus sebagian efek.",
      );
      return;
    }
    dispatch({ type: "replaceAutoSfx", items });
    setMessage(null);
    pushNotice({ message: `${items.length} efek dipasang. Efek yang Anda pasang atau ubah sendiri tidak disentuh.` });
  };

  const handleClear = () => {
    if (locked || !hasAuto) return;
    dispatch({ type: "replaceAutoSfx", items: [] });
    setMessage(null);
  };

  return (
    <div className="editor-auto-sfx-box">
      <h3 className="editor-lib-heading caps">PASANG OTOMATIS</h3>
      <p className="key-footnote">Di awal hook, angka, dan kata yang ada di hook.</p>
      <div className="editor-auto-sfx-density" role="group" aria-label="Kepadatan efek otomatis">
        {DENSITIES.map((d) => {
          const active = density === d.id;
          return (
            <button
              key={d.id}
              type="button"
              className={`editor-btn${active ? " is-active" : ""}`}
              aria-pressed={active}
              disabled={locked}
              onClick={() => setDensity(d.id)}
            >
              {d.label}
            </button>
          );
        })}
      </div>
      <div className="editor-auto-sfx-actions">
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={handlePlace}
        >
          Pasang
        </button>
        <button
          type="button"
          className="editor-btn"
          disabled={locked || !hasAuto}
          onClick={handleClear}
        >
          Hapus otomatis
        </button>
      </div>
      {message ? (
        <p className="key-footnote" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
