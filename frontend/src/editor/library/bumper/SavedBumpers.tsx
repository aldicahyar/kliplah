import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  isSavedBumperGone, useDeleteSavedBumper, useSavedBumpers, useUpdateSavedBumper, type SavedBumperPreset,
} from "../../../api/bumperPresets";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { useNotice } from "../../../components/notice/NoticeProvider";
import { focusIfLost } from "../../../lib/focusIfLost";
import type { BumperPosition, BumperSpec } from "../../bumper/bumperDoc";
import { CoverError } from "../cover/CoverNotes";
import { SampleRetry } from "./SampleImage";
import { leftOutNote, SaveBumper } from "./SaveBumper";
import { sampleOf, SavedBumperTile, type SavedBumperChangeKind } from "./SavedBumperTile";
import { useBusy } from "./useBusy";
import { useSampleQueue } from "./useSampleQueue";

const NOTHING: SavedBumperPreset[] = [];

export interface SavedBumpersProps {
  clipId: string;
  position: BumperPosition;
  aspect: string;
  sampleRevision: string;
  /** What is in the clip now; null as well while another kind is being looked at. */
  bumper: BumperSpec | null;
  settled: () => Promise<BumperSpec | null>;
  onUse: (id: string) => void;
  /** Hides saved videos while keeping broken entries visible for deletion. */
  cardsOnly?: boolean;
  /** How the use of a saved one is going. */
  children: ReactNode;
}

interface Question {
  kind: SavedBumperChangeKind;
  preset: SavedBumperPreset;
}

const QUESTIONS: Record<SavedBumperChangeKind, { title: string; confirm: string; body: (name: string) => string }> = {
  overwrite: {
    title: "Perbarui bumper?",
    confirm: "Perbarui",
    body: (name) => `Isi lama "${name}" akan diganti dan tidak bisa dikembalikan. Klip yang sudah memakainya tidak berubah.`,
  },
  delete: {
    title: "Hapus bumper?",
    confirm: "Hapus",
    body: (name) => `"${name}" akan dihapus dan tidak bisa dikembalikan. Klip yang sudah memakainya tidak berubah.`,
  },
};

interface ChangeDialogProps extends Pick<SavedBumpersProps, "position" | "bumper" | "settled"> {
  question: Question | null;
  onClose: () => void;
}

/** Asks before something saved is lost. */
function ChangeDialog({ question, position, bumper, settled, onClose }: ChangeDialogProps) {
  const { pushNotice } = useNotice();
  const { mutateAsync: update } = useUpdateSavedBumper();
  const { mutateAsync: remove } = useDeleteSavedBumper();
  const { busy, run } = useBusy();
  const [error, setError] = useState<string | null>(null);
  const text = question && QUESTIONS[question.kind];
  const note = question?.kind === "overwrite" ? leftOutNote(bumper, position) : null;

  const close = () => {
    if (busy) return;
    setError(null);
    onClose();
  };
  const change = async ({ kind, preset }: Question) => {
    if (kind === "delete") {
      await remove(preset.id);
      return `"${preset.name}" dihapus dari koleksi.`;
    }
    const now = await settled();
    if (now === null) throw new Error("Tidak ada bumper di klip ini untuk disimpan.");
    await update({ id: preset.id, bumper: now });
    return `"${preset.name}" diperbarui.`;
  };
  const confirm = async () => {
    if (!question) return;
    setError(null);
    try {
      const message = await change(question);
      onClose();
      pushNotice({ message });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Koleksi gagal diubah.");
    }
  };

  return (
    <ConfirmDialog
      open={question !== null}
      title={text?.title ?? ""}
      body={question && text ? text.body(question.preset.name) : ""}
      confirmLabel={text?.confirm ?? ""}
      cancelLabel="Batal"
      pending={busy}
      onConfirm={() => void run(confirm)}
      onClose={close}
    >
      {note !== null ? <p className="ed-dialog-body">{note}</p> : null}
      <CoverError text={error} />
    </ConfirmDialog>
  );
}

/** Intros or outros the user saved, for use in any clip. */
export function SavedBumpers(props: SavedBumpersProps) {
  const { clipId, position, aspect, sampleRevision, bumper, settled, onUse, cardsOnly, children } = props;
  const { pushNotice } = useNotice();
  const { data, isPending, isError, refetch } = useSavedBumpers();
  const { mutateAsync: update } = useUpdateSavedBumper();
  const [question, setQuestion] = useState<Question | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  const presets = (data ?? NOTHING).filter(
    (preset) => preset.position === position && (!cardsOnly || preset.bumper?.kind !== "video"),
  );
  const urls = new Map(presets.map((preset) => [preset.id, sampleOf(clipId, preset, sampleRevision)]));
  const samples = useSampleQueue(
    presets.filter((preset) => preset.bumper?.kind === "kartu").map((preset) => urls.get(preset.id) ?? ""),
  );

  const openedRef = useRef(false);
  useEffect(() => {
    // What had the focus may have gone: the name form, or a tile that was deleted. Not when the menu has just opened.
    if (openedRef.current && question === null) {
      focusIfLost(sectionRef.current?.querySelector<HTMLElement>("input, button:not(:disabled)"));
    }
    if (data) openedRef.current = true;
  }, [data, naming, question]);

  const rename = async (preset: SavedBumperPreset, name: string) => {
    setGone(null);
    try {
      const renamed = await update({ id: preset.id, name });
      pushNotice({ message: `Nama bumper diganti menjadi "${renamed.name}".` });
    } catch (err) {
      // The tile goes with the reloaded list, and would take its own error along.
      if (isSavedBumperGone(err)) setGone(err.message);
      throw err;
    }
  };

  return (
    <section ref={sectionRef} className="bumper-saved" aria-label="Koleksi saya">
      <h3 className="editor-lib-subheading caps">Koleksi saya</h3>
      <SaveBumper
        position={position}
        bumper={bumper}
        settled={settled}
        onForm={setNaming}
        refusalText={cardsOnly ? "Pilih kartu dulu untuk disimpan ke koleksi." : undefined}
      />
      {isPending ? <p className="key-footnote">Memuat koleksi...</p> : null}
      {isError ? (
        <div className="preset-error-row">
          <CoverError text="Koleksi gagal dimuat." />
          <button type="button" className="editor-btn" onClick={() => void refetch()}>
            Coba lagi
          </button>
        </div>
      ) : null}
      {data && presets.length === 0 ? (
        <p className="key-footnote">{`Belum ada ${cardsOnly ? "kartu" : "bumper"} tersimpan untuk ${position}.`}</p>
      ) : null}
      {presets.length > 0 ? (
        <ul className="bumper-presets bumper-saved-list" aria-label="Bumper tersimpan">
          {presets.map((preset) => (
            <SavedBumperTile
              key={preset.id}
              preset={preset}
              sampleUrl={urls.get(preset.id) ?? ""}
              aspect={aspect}
              samples={samples}
              canOverwrite={bumper !== null && bumper.kind !== "cuplikan"}
              onUse={() => {
                setGone(null);
                onUse(preset.id);
              }}
              onRename={(name) => rename(preset, name)}
              onChange={(kind) => {
                setGone(null);
                setQuestion({ kind, preset });
              }}
            />
          ))}
        </ul>
      ) : null}
      <SampleRetry samples={samples} />
      {children}
      <CoverError text={gone} />
      <ChangeDialog
        question={question}
        position={position}
        bumper={bumper}
        settled={settled}
        onClose={() => setQuestion(null)}
      />
    </section>
  );
}
