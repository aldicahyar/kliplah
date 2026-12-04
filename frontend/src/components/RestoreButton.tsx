import { useState } from "react";
import { ApiError } from "../api/client";
import { formatSize, useRestoreEstimate, useRestoreProject } from "../api/storage";
import { ConfirmDialog } from "./ConfirmDialog";

/** "Pulihkan video": re-download an archived YouTube project's source (download, audio, proxy only). */
export function RestoreButton({ projectId, className = "link-act" }: { projectId: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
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
          setMessage(null);
          setOpen(true);
        }}
      >
        Pulihkan video
      </button>
      {message ? (
        <span className="key-footnote" role="status">
          {message}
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
              setMessage("Pemulihan video masuk antrean.");
              setOpen(false);
            },
            onError: (err) => {
              setMessage(err instanceof ApiError || err instanceof Error ? err.message : "Gagal memulihkan video.");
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
