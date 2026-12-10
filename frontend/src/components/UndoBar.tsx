export interface UndoBarProps {
  message: string;
  startedAt: number;
  durationMs: number;
  pending: boolean;
  actionLabel?: string;
  onUndo: () => void;
}

/** Editorial undo bar with linear countdown strip. */
export function UndoBar({
  message,
  startedAt,
  durationMs,
  pending,
  actionLabel = "Batalkan (Z)",
  onUndo,
}: UndoBarProps) {
  return (
    <div className="undo-bar" role="status" aria-live="polite">
      <div className="undo-bar-row">
        <span className="undo-bar-msg">{message}</span>
        <button
          type="button"
          className="link-act"
          disabled={pending}
          onClick={onUndo}
        >
          {actionLabel}
        </button>
      </div>
      <div
        key={startedAt}
        className="undo-countdown"
        aria-hidden="true"
        style={{ animationDuration: `${durationMs}ms` }}
      />
    </div>
  );
}
