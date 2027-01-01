import { ZOOM_LIMITS, type SplitPerson } from "../../lib/peopleSplit";

export interface SplitPeopleListProps {
  people: SplitPerson[];
  /** Stable keys in the same order; without them people are told apart by their place. */
  ids?: number[];
  disabled?: boolean;
  onZoom: (index: number, value: number) => void;
  onZoomEnd?: () => void;
  onMove: (from: number, to: number) => void;
  onRemove?: (index: number) => void;
}

const ZOOM_STEP = 0.05;

/** One row per person: how close they are shown and their place on screen. */
export function SplitPeopleList({
  people,
  ids,
  disabled = false,
  onZoom,
  onZoomEnd,
  onMove,
  onRemove,
}: SplitPeopleListProps) {
  return (
    <ol className="split-people" aria-label="Orang di layar">
      {people.map((person, i) => {
        const number = i + 1;
        return (
          <li key={ids?.[i] ?? i} className="split-person">
            <span className="split-person-number tabular" aria-hidden="true">{number}</span>
            <label className="split-person-zoom">
              <span>Perbesar</span>
              <input
                type="range"
                aria-label={`Perbesar orang ${number}`}
                min={ZOOM_LIMITS[0]}
                max={ZOOM_LIMITS[1]}
                step={ZOOM_STEP}
                value={person.zoom}
                disabled={disabled}
                onChange={(event) => onZoom(i, Number(event.target.value))}
                onBlur={onZoomEnd}
                onPointerUp={onZoomEnd}
              />
            </label>
            <span className="split-person-actions">
              <button
                type="button"
                className="editor-btn"
                aria-label={`Naik, orang ${number}`}
                disabled={disabled || i === 0}
                onClick={() => onMove(i, i - 1)}
              >
                Naik
              </button>
              <button
                type="button"
                className="editor-btn"
                aria-label={`Turun, orang ${number}`}
                disabled={disabled || i === people.length - 1}
                onClick={() => onMove(i, i + 1)}
              >
                Turun
              </button>
              {onRemove ? (
                <button
                  type="button"
                  className="editor-btn"
                  aria-label={`Hapus, orang ${number}`}
                  disabled={disabled}
                  onClick={() => onRemove(i)}
                >
                  Hapus
                </button>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
