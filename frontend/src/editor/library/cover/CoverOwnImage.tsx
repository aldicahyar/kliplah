import { useId, useState } from "react";
import type { CoverMaterials } from "../../../api/cover";
import { AI_WRITING, WRITING_STOPPED } from "./coverTexts";
import { CoverError, CoverStatus } from "./CoverNotes";
import { ImageUploads, type ImageUploadsProps } from "./ImageUploads";
import { PromptText } from "./PromptText";
import { useCoverTask } from "./useCoverTask";

export interface CoverOwnImageProps extends ImageUploadsProps {
  clipId: string;
  prompt: CoverMaterials["image_prompt"] | undefined;
  unreachable: boolean;
  disabled?: boolean;
}

/** Pictures of the user, and a prompt for making one elsewhere; closed until it is asked for. */
export function CoverOwnImage({ clipId, prompt, unreachable, disabled = false, ...picking }: CoverOwnImageProps) {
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
        disabled={disabled}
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
            {prompt?.text ? (
              <PromptText
                label="Prompt gambar"
                text={prompt.text}
                hint="Tempel di layanan gambar pilihan Anda, lalu unggah hasilnya di sini."
              />
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}
