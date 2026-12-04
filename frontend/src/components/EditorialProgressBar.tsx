export interface EditorialProgressBarProps {
  progressPct: number | null;
  label: string;
  detailText?: string | null;
  durationText?: string | null;
  stallText?: string | null;
}

/** Editorial 3px signal-yellow progress bar supporting determinate and reduced-motion indeterminate states. */
export function EditorialProgressBar({
  progressPct,
  label,
  detailText,
  durationText,
  stallText,
}: EditorialProgressBarProps) {
  const isDeterminate = progressPct !== null;
  const clampedPct = isDeterminate
    ? Math.min(100, Math.max(0, Number.isFinite(progressPct) ? progressPct : 0))
    : null;
  const pct = clampedPct !== null ? Math.round(clampedPct) : null;

  return (
    <div className="ed-progress">
      <div
        className={`ed-progress-track${isDeterminate ? "" : " is-indeterminate"}`}
        role="progressbar"
        aria-label={label}
        aria-valuemin={isDeterminate ? 0 : undefined}
        aria-valuemax={isDeterminate ? 100 : undefined}
        aria-valuenow={pct ?? undefined}
        aria-valuetext={isDeterminate ? `${pct}%` : "Sedang berjalan"}
      >
        <div
          className="ed-progress-fill"
          style={clampedPct !== null ? { width: `${clampedPct}%` } : undefined}
        />
      </div>

      {!isDeterminate ? (
        <span className="ed-progress-static-cue caps">Sedang berjalan</span>
      ) : null}

      {detailText || durationText ? (
        <div className="ed-progress-meta">
          {detailText ? <span className="ed-progress-detail">{detailText}</span> : null}
          {durationText ? (
            <span className="ed-progress-duration tabular">{durationText}</span>
          ) : null}
        </div>
      ) : null}

      {stallText ? (
        <p className="ed-progress-stall key-footnote" role="status">
          {stallText}
        </p>
      ) : null}
    </div>
  );
}
