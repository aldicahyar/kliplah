import { useMutation } from "@tanstack/react-query";
import { downloadCover } from "../api/cover";
import { useNotice } from "./notice/NoticeProvider";

export interface CoverDownloadButtonProps {
  clipId: string;
  className: string;
  /** Saves what the picture depends on first; false when that did not work. */
  beforeDownload?: () => Promise<boolean>;
}

/** The saved state decides what the server draws, so nothing is downloaded while a change is unsaved. */
async function saveThenDownload({ clipId, beforeDownload }: CoverDownloadButtonProps): Promise<void> {
  const saved = beforeDownload ? await beforeDownload().catch(() => false) : true;
  if (!saved) throw new Error("Perubahan belum tersimpan. Coba lagi.");
  await downloadCover(clipId);
}

/** "Unduh sampul", also inside a row that reacts to clicks itself. */
export function CoverDownloadButton(props: CoverDownloadButtonProps) {
  const { pushNotice } = useNotice();
  const { mutate, isPending, error } = useMutation({
    mutationFn: saveThenDownload,
    onSuccess: () => pushNotice({ message: "Sampul diunduh." }),
  });
  return (
    <>
      <button
        type="button"
        className={props.className}
        disabled={isPending}
        onClick={(e) => {
          e.stopPropagation();
          mutate(props);
        }}
      >
        {isPending ? "Menyiapkan sampul..." : "Unduh sampul"}
      </button>
      {error !== null ? (
        <span className="editor-field-error" role="alert">
          {error.message}
        </span>
      ) : null}
    </>
  );
}
