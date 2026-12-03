export interface ConfirmBarProps {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  ariaLabel?: string;
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Inline editorial confirmation bar (rule-bordered, 0px radius, no shadow, no window.confirm). */
export function ConfirmBar({
  title = "KONFIRMASI TINDAKAN",
  message,
  confirmLabel = "Ya, lanjutkan",
  cancelLabel = "Batal",
  ariaLabel = "Konfirmasi tindakan",
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmBarProps) {
  return (
    <section className="confirm-bar" role="region" aria-label={ariaLabel}>
      <div className="confirm-bar-copy">
        <span className="caps">{title}</span>
        <p className="standfirst">{message}</p>
      </div>
      <div className="confirm-bar-actions">
        <button
          type="button"
          className="btn-outline"
          disabled={pending}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="link-act is-sub"
          disabled={pending}
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      </div>
    </section>
  );
}
