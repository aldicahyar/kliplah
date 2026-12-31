import { useEffect, useId, useRef, useState } from "react";
import { useCreateSavedBumper } from "../../../api/bumperPresets";
import { useNotice } from "../../../components/notice/NoticeProvider";
import type { BumperPosition, BumperSpec } from "../../bumper/bumperDoc";
import { PresetNameForm } from "../PresetNameForm";
import { useBusy } from "./useBusy";

/** What the collection leaves out of the bumper; null when it keeps everything. */
export function leftOutNote(bumper: BumperSpec | null, position: BumperPosition): string | null {
  if (bumper?.kind !== "kartu") return null;
  const hasFrame = bumper.pictures.some((base) => base.kind === "frame");
  if (position === "outro") return hasFrame ? "Gambar akan diambil dari klip yang memakainya." : null;
  return `${hasFrame ? "Gambar, teks," : "Teks,"} durasi, transisi, dan suara intro diatur per klip.`;
}

function refusal(bumper: BumperSpec | null, refusalText?: string): string | null {
  if (bumper === null) return refusalText ?? "Pilih kartu atau video dulu untuk disimpan ke koleksi.";
  return bumper.kind === "cuplikan" ? "Cuplikan berisi momen klip ini, jadi tidak bisa disimpan ke koleksi." : null;
}

export interface SaveBumperProps {
  position: BumperPosition;
  bumper: BumperSpec | null;
  /** The bumper of the clip after everything that is still being typed or saved. */
  settled: () => Promise<BumperSpec | null>;
  /** The form is there, or gone again. */
  onForm: (open: boolean) => void;
  /** Replaces the hint shown when nothing is selected to save. */
  refusalText?: string;
}

/** Puts the intro or outro of this clip in the collection under a name. */
export function SaveBumper({ position, bumper, settled, onForm, refusalText }: SaveBumperProps) {
  const { pushNotice } = useNotice();
  const { mutateAsync: create } = useCreateSavedBumper();
  const { busy, run } = useBusy();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();
  const reason = refusal(bumper, refusalText);
  const naming = open && reason === null;
  const onFormRef = useRef(onForm);
  onFormRef.current = onForm;
  useEffect(() => onFormRef.current(naming), [naming]);
  if (open && reason !== null) setOpen(false); // what was to be saved is gone

  const save = async (name: string) => {
    setError(null);
    try {
      const now = await settled();
      if (now === null) return;
      const made = await create({ name, position, bumper: now });
      setOpen(false);
      pushNotice({ message: `"${made.name}" disimpan ke koleksi.` });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan ke koleksi.");
    }
  };

  if (naming) {
    const note = leftOutNote(bumper, position);
    return (
      <>
        <PresetNameForm
          initialName=""
          pending={busy}
          error={error}
          onSubmit={(name) => void run(() => save(name))}
          onCancel={() => setOpen(false)}
        />
        {note !== null ? <p className="key-footnote">{note}</p> : null}
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        className="editor-btn"
        disabled={reason !== null}
        aria-describedby={reason !== null ? reasonId : undefined}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Simpan ke koleksi
      </button>
      {reason !== null ? (
        <p id={reasonId} className="key-footnote">
          {reason}
        </p>
      ) : null}
    </>
  );
}
