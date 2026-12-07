export interface BulkActionBarProps {
  count: number;
  pending: boolean;
  onReady: () => void;
  onReject: () => void;
  onClear: () => void;
}

/** Sticky editorial bulk action bar for selected clips in `/tinjau`. */
export function BulkActionBar({
  count,
  pending,
  onReady,
  onReject,
  onClear,
}: BulkActionBarProps) {
  return (
    <div className="bulk-action-bar" role="region" aria-label="Aksi klip terpilih">
      <span className="tabular bulk-action-count">{`${count} dipilih`}</span>
      <div className="bulk-action-buttons">
        <button
          type="button"
          className="btn-outline"
          disabled={pending}
          onClick={onReady}
        >
          Setuju
        </button>
        <button
          type="button"
          className="btn-outline"
          disabled={pending}
          onClick={onReject}
        >
          Tolak
        </button>
        <button
          type="button"
          className="link-act is-sub"
          onClick={onClear}
        >
          Batal pilih
        </button>
      </div>
    </div>
  );
}
