import { useState } from "react";
import { ApiError } from "../api/client";
import { formatSize, useRestoreEstimate, useRestoreProject } from "../api/storage";
import { ConfirmDialog } from "./ConfirmDialog";
import { useNotice } from "./notice/NoticeProvider";

/** "Pulihkan video": re-download an archived YouTube project's source (download, audio, proxy only). */
export function RestoreButton({ projectId, className = "link-act" }: { projectId: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { pushNotice } = useNotice();
  const estimate = useRestoreEstimate(projectId, open);
  const restore = useRestoreProject();

  const size = estimate.data?.estimated_download_bytes;
  const sizeText = estimate.isLoading
    ? "Menghitung ukuran unduhan..."
    : typeof size === "number" && size > 0
      ? `Perkiraan unduhan sekitar ${formatSize(size)}.`
      : "Ukuran unduhan belum diketahui.";

  return (
    <>
      <button
        type="button"
        className={className}
        disabled={restore.isPending}
        onClick={() => {
          setFailure(null);
          setOpen(true);
        }}
      >
        Pulihkan video
      </button>
      {failure ? (
        <span className="key-footnote" role="alert">
          {failure}
        </span>
      ) : null}
      <ConfirmDialog
        open={open}
        title="Pulihkan video?"
        body={
          "Video diunduh ulang dari YouTube, lalu proxy dan audio dibuat lagi. Klip, skor, transkrip, dan hasil " +
          "analisis tidak berubah."
        }
        confirmLabel="Ya, pulihkan"
        cancelLabel="Kembali"
        pending={restore.isPending}
        onClose={() => setOpen(false)}
        onConfirm={() =>
          restore.mutate(projectId, {
            onSuccess: () => {
              pushNotice({ message: "Pemulihan video masuk antrean." });
              setOpen(false);
            },
            onError: (err) => {
              setFailure(err instanceof ApiError || err instanceof Error ? err.message : "Gagal memulihkan video.");
              setOpen(false);
            },
          })
        }
      >
        <p className="ed-dialog-body tabular">{sizeText}</p>
        {estimate.isError ? (
          <p className="storage-warning">
            {`Ukuran unduhan tidak bisa dicek: ${
              estimate.error instanceof Error ? estimate.error.message : "kesalahan tidak diketahui"
            }`}
          </p>
        ) : null}
        {estimate.data?.disk_warning ? <p className="storage-warning">{estimate.data.disk_warning}</p> : null}
      </ConfirmDialog>
    </>
  );
}
