import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { CanvasSize, CropRect } from "../../cover/freeCrop";
import { CoverCropPreview } from "./CoverCropPreview";
import { FreeCropCanvas } from "./FreeCropCanvas";

export interface FreeCropEditorModalProps {
  open: boolean;
  title: string;
  sourceUrl: string;
  sourceSize: CanvasSize;
  slotAspect: number;
  initialCrop: CropRect;
  saving: boolean;
  sourceFailed?: boolean;
  error: string | null;
  fullCardPreview?: ReactNode;
  resultLabel?: string;
  refetchLabel?: string;
  refetchPending?: boolean;
  onRefetch?: () => void;
  onCropChange?: (crop: CropRect) => void;
  onCommitPreview?: (crop: CropRect) => void;
  onSourceLoad?: (size: CanvasSize) => void;
  onSourceError?: () => void;
  onSave: (crop: CropRect) => void;
  onCancel: () => void;
}

const FULL_CROP: CropRect = { x0: 0, y0: 0, x1: 1, y1: 1 };
const DEFAULT_RESULT_LABEL = "Hasil Gambar";
const DEFAULT_REFETCH_LABEL = "Ambil ulang detik pemutar";

/** Spacious native `<dialog>` editor for free-form 8-handle cropping with live `Utuh + Blur` preview. */
export function FreeCropEditorModal({
  open,
  title,
  sourceUrl,
  sourceSize,
  slotAspect,
  initialCrop,
  saving,
  sourceFailed = false,
  error,
  fullCardPreview,
  resultLabel = DEFAULT_RESULT_LABEL,
  refetchLabel = DEFAULT_REFETCH_LABEL,
  refetchPending = false,
  onRefetch,
  onCropChange,
  onCommitPreview,
  onSourceLoad,
  onSourceError,
  onSave,
  onCancel,
}: FreeCropEditorModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const initialFocusRef = useRef<HTMLButtonElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const draggingRef = useRef(false);
  const closingFromEffectRef = useRef(false);
  const initialCropRef = useRef<CropRect>(initialCrop);
  const prevOpenRef = useRef<boolean>(open);
  const prevSourceUrlRef = useRef<string>(sourceUrl);
  const [crop, setCrop] = useState<CropRect>(initialCrop);
  const cropRef = useRef<CropRect>(initialCrop);
  const titleId = useId();

  initialCropRef.current = initialCrop;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closingFromEffectRef.current = false;
    draggingRef.current = false;
    if (!dialog.open) {
      dialog.showModal();
    }
    initialFocusRef.current?.focus();
    // Runs on close and also when unmounted while open so focus always returns to the trigger.
    return () => {
      draggingRef.current = false;
      if (dialog.open) {
        closingFromEffectRef.current = true;
        dialog.close();
      }
      previousFocus?.focus();
    };
  }, [open]);

  // Only reset when reopening or swapping sourceUrl; omitting initialCrop prevents parent re-renders from wiping drag state.
  useEffect(() => {
    const reopened = open && !prevOpenRef.current;
    const sourceChanged = open && sourceUrl !== prevSourceUrlRef.current;
    prevOpenRef.current = open;
    prevSourceUrlRef.current = sourceUrl;
    if (reopened || sourceChanged) {
      const next = initialCropRef.current;
      cropRef.current = next;
      setCrop(next);
    }
  }, [open, sourceUrl]);

  const updateCrop = (next: CropRect) => {
    cropRef.current = next;
    setCrop(next);
    onCropChange?.(next);
  };

  const commitCrop = (next: CropRect) => {
    onCommitPreview?.(next);
  };

  const handleDismiss = () => {
    if (!saving) onCancel();
  };

  const handleReset = () => {
    updateCrop(FULL_CROP);
    commitCrop(FULL_CROP);
  };

  return (
    <dialog
      ref={dialogRef}
      className="cover-crop-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        handleDismiss();
      }}
      onClose={() => {
        if (closingFromEffectRef.current) {
          closingFromEffectRef.current = false;
          return;
        }
        if (dialogRef.current?.open) return;
        handleDismiss();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          handleDismiss();
        }
      }}
      onMouseDown={(event) => {
        pressedOutsideRef.current = event.target === dialogRef.current;
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && pressedOutsideRef.current && !draggingRef.current) {
          handleDismiss();
        }
      }}
    >
      {open ? (
        <div className="cover-crop-shell">
          <header className="cover-crop-head">
            <h2 id={titleId} className="cover-crop-title">
              {title}
            </h2>
            <p className="cover-crop-hint">
              Geser kotak untuk memindahkan area potong. Tarik 8 titik kuning untuk mengatur ukuran bebas.
            </p>
          </header>

          <div className="cover-crop-body">
            <FreeCropCanvas
              sourceUrl={sourceUrl}
              sourceSize={sourceSize}
              crop={crop}
              cropRef={cropRef}
              disabled={saving}
              onUpdateCrop={updateCrop}
              onCommitCrop={commitCrop}
              onDraggingChange={(dragging) => {
                draggingRef.current = dragging;
              }}
              onSourceLoad={onSourceLoad}
              onSourceError={onSourceError}
            />

            <aside className="cover-crop-aside">
              {fullCardPreview !== undefined ? (
                <section className="cover-crop-preview-block">
                  <h3 className="cover-crop-section-title caps">Pratinjau Kartu Penuh</h3>
                  <div className="cover-crop-full-card">{fullCardPreview}</div>
                </section>
              ) : null}

              <section className="cover-crop-preview-block">
                <div className="cover-crop-result-head">
                  <h3 className="cover-crop-section-title caps">{resultLabel}</h3>
                  <span className="cover-crop-badge">Utuh + Blur</span>
                </div>
                <CoverCropPreview
                  sourceUrl={sourceUrl}
                  sourceSize={sourceSize}
                  crop={crop}
                  slotAspect={slotAspect}
                  label={resultLabel}
                />
              </section>
            </aside>
          </div>

          {error ? (
            <p className="editor-field-error cover-crop-error" role="alert">
              {error}
            </p>
          ) : null}

          <footer className="cover-crop-footer">
            <div className="cover-crop-footer-group">
              <button
                ref={initialFocusRef}
                type="button"
                className="editor-btn cover-crop-action-btn"
                disabled={saving || sourceFailed}
                onClick={handleReset}
              >
                Reset kotak
              </button>
              {onRefetch ? (
                <button
                  type="button"
                  className="editor-btn cover-crop-action-btn"
                  disabled={refetchPending || saving}
                  aria-busy={refetchPending || undefined}
                  onClick={onRefetch}
                >
                  {refetchLabel}
                </button>
              ) : null}
            </div>
            <div className="cover-crop-footer-group">
              <button type="button" className="btn-outline cover-crop-action-btn" disabled={saving} onClick={handleDismiss}>
                Batal
              </button>
              <button
                type="button"
                className="btn-signal"
                disabled={saving || sourceFailed}
                aria-busy={saving || undefined}
                onClick={() => onSave(cropRef.current)}
              >
                {saving ? "Menyimpan..." : "Simpan"}
              </button>
            </div>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
