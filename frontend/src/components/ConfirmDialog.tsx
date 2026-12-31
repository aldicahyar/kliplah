import { useEffect, useId, useRef, type ReactNode } from "react";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  pending?: boolean;
  /** Nothing to confirm yet; cancelling stays possible. */
  confirmDisabled?: boolean;
  /** Optional details rendered under the body text. */
  children?: ReactNode;
}

/** Accessible editorial confirmation modal built on native `<dialog>`. */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onClose,
  pending = false,
  confirmDisabled = false,
  children,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) {
      return;
    }
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open && !dialog.hasAttribute("open")) {
      dialog.showModal();
    }
    cancelBtnRef.current?.focus();
    // Runs when `open` turns off and also when the dialog is removed while still open.
    return () => {
      if (dialog.open || dialog.hasAttribute("open")) {
        dialog.close();
      }
      previousFocus?.focus();
    };
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="ed-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          // React closes the dialog before the event reaches window, where Escape would act on the page behind it.
          event.stopPropagation();
          onClose();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          onClose();
        }
      }}
    >
      {open ? (
        <div className="ed-dialog-inner">
          <h2 id={titleId} className="ed-dialog-title">
            {title}
          </h2>
          <p id={bodyId} className="ed-dialog-body">
            {body}
          </p>
          {children}
          <div className="ed-dialog-actions">
            <button
              ref={cancelBtnRef}
              type="button"
              className="btn-outline"
              onClick={onClose}
              disabled={pending}
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              className="btn-signal"
              onClick={onConfirm}
              disabled={pending || confirmDisabled}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
