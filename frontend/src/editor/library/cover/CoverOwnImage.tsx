import { useId, useState } from "react";
import type { CoverMaterials } from "../../../api/cover";
import { useNotice } from "../../../components/notice/NoticeProvider";
import { AI_WRITING, WRITING_STOPPED } from "./coverTexts";
import { CoverError, CoverStatus } from "./CoverNotes";
import { ImageUploads, type ImageUploadsProps } from "./ImageUploads";
import { useCoverTask } from "./useCoverTask";

export interface CoverOwnImageProps extends ImageUploadsProps {
  clipId: string;
  prompt: CoverMaterials["image_prompt"] | undefined;
  unreachable: boolean;
}

function PromptText({ text }: { text: string }) {
  const { pushNotice } = useNotice();
  const [error, setError] = useState<string | null>(null);
  const copy = async () => {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      pushNotice({ message: "Prompt disalin." });
    } catch {
      setError("Prompt gagal disalin. Pilih teksnya, lalu salin sendiri.");
    }
  };
  return (
    <>
      <label className="editor-field">
        <span>Prompt gambar</span>
        <textarea className="cover-prompt" rows={5} readOnly value={text} />
      </label>
      <button type="button" className="editor-btn" onClick={() => void copy()}>
        Salin
      </button>
      <CoverError text={error} />
      <p className="key-footnote">Tempel di layanan gambar pilihan Anda, lalu unggah hasilnya di sini.</p>
    </>
  );
}

/** Pictures of the user, and a prompt for making one elsewhere; closed until it is asked for. */
export function CoverOwnImage({ clipId, prompt, unreachable, ...picking }: CoverOwnImageProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const writing = useCoverTask({ clipId, job: "image-prompt", part: prompt, unreachable, stoppedText: WRITING_STOPPED });
  return (
    <>
      <button
        type="button"
        className="editor-btn"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((was) => !was)}
      >
        Pakai gambar sendiri
      </button>
      <div id={bodyId} className="cover-own" hidden={!open}>
        {open ? (
          <>
            <ImageUploads {...picking} />
            <button type="button" className="editor-btn" disabled={writing.running} onClick={writing.start}>
              Buat prompt sampul
            </button>
            <CoverStatus text={writing.running ? AI_WRITING : null} />
            <CoverError text={writing.error} />
            {prompt?.text ? <PromptText text={prompt.text} /> : null}
          </>
        ) : null}
      </div>
    </>
  );
}
