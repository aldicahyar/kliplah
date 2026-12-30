export interface StageSwitchProps<View extends string> {
  views: ReadonlyArray<{ id: View; label: string }>;
  view: View;
  onView: (view: View) => void;
}

/** Chooses between the video and what lies over it. */
export function StageSwitch<View extends string>({ views, view, onView }: StageSwitchProps<View>) {
  return (
    <div className="cover-stage-switch" role="group" aria-label="Tampilan panggung">
      {views.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          className={`editor-btn${view === id ? " is-active" : ""}`}
          aria-pressed={view === id}
          onClick={() => onView(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export interface StageNotesProps {
  busyText: string | null;
  error: string | null;
  onRetry: () => void;
}

export function StageNotes({ busyText, error, onRetry }: StageNotesProps) {
  return (
    <>
      <p className="cover-stage-note" role="status">
        {busyText}
      </p>
      {error !== null ? (
        <div className="cover-stage-error" role="alert">
          <span>{error}</span>
          <button type="button" className="editor-btn" onClick={onRetry}>
            Coba lagi
          </button>
        </div>
      ) : null}
    </>
  );
}
