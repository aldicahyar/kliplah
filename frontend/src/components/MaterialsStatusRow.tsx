import { useEffect, useRef, useState } from "react";
import { type ClipCrossItem, useRegenerateMaterials } from "../api/clips";

export interface MaterialsStatusRowProps {
  clip: ClipCrossItem;
}

function sameOptions(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function MaterialsStatusRow({ clip }: MaterialsStatusRowProps) {
  const mutation = useRegenerateMaterials();
  const [hookKeptNotice, setHookKeptNotice] = useState(false);

  const prevRef = useRef<{ status: string; hookOptions: string[] }>({
    status: clip.materials_status,
    hookOptions: clip.hook_options ?? [],
  });

  useEffect(() => {
    const prev = prevRef.current;
    const nextOptions = clip.hook_options ?? [];
    if (clip.materials_status === "running") {
      setHookKeptNotice(false);
    } else if (
      prev.status === "running" &&
      clip.materials_status === "idle" &&
      (clip.edited_fields ?? []).includes("hook_text") &&
      !sameOptions(prev.hookOptions, nextOptions)
    ) {
      setHookKeptNotice(true);
    }
    prevRef.current = { status: clip.materials_status, hookOptions: nextOptions };
  }, [clip.materials_status, clip.hook_options, clip.edited_fields]);

  const isRunning = clip.materials_status === "running";
  const isFailed = clip.materials_status === "failed";
  const isRendering = clip.status === "rendering";
  const disabled = isRunning || isRendering || mutation.isPending;

  const buttonLabel = isFailed ? "Coba lagi" : "Buat ulang hook dan caption";
  const actionError = mutation.error instanceof Error ? mutation.error.message : null;
  const errorText = isFailed
    ? clip.materials_error || "Gagal membuat ulang hook dan caption."
    : actionError;

  return (
    <div className="materials-status-row" onClick={(e) => e.stopPropagation()}>
      <div className="materials-status-main">
        {clip.materials_stale ? (
          <span className="key-footnote materials-status-stale">
            Isi klip berubah sejak hook dan caption dibuat.
          </span>
        ) : null}

        {isRunning ? (
          <span className="key-footnote materials-status-running">
            Membuat ulang hook dan caption... (biasanya 2-5 menit)
          </span>
        ) : null}

        {hookKeptNotice && !isRunning ? (
          <span className="key-footnote materials-status-kept">
            Hook kamu tetap dipakai; opsi AI baru tersedia.
          </span>
        ) : null}

        <button
          type="button"
          className="link-act is-sub materials-status-btn"
          disabled={disabled}
          onClick={() => {
            setHookKeptNotice(false);
            mutation.mutate(clip.id);
          }}
        >
          {buttonLabel}
        </button>
      </div>

      {errorText ? (
        <p className="clip-hook-error" role="alert">
          {errorText}
        </p>
      ) : null}
    </div>
  );
}
