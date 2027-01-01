import type { CoverFrame } from "../../api/cover";
import { personCrop, splitParts, type SplitPerson } from "../../lib/peopleSplit";
import type { PersonName } from "../../lib/nameLabel";
import { NAME_TABLE } from "../../lib/titlePanel";
import type { OutputCanvas } from "../canvas";

export interface NameFieldsProps {
  values: PersonName[];
  isSplit: boolean;
  splitPeople?: SplitPerson[];
  frame: CoverFrame | null;
  outputCanvas: OutputCanvas;
  suggestions: PersonName[];
  suggestionsError: boolean;
  onFocusRow: (index: number) => void;
  onChange: (index: number, patch: Partial<PersonName>) => void;
  onPickSuggestion: (entry: PersonName) => void;
}

/** One or 2-3 name/role input pairs with optional split crop thumbnails and prior-name chips. */
export function NameFields({
  values,
  isSplit,
  splitPeople = [],
  frame,
  outputCanvas,
  suggestions,
  suggestionsError,
  onFocusRow,
  onChange,
  onPickSuggestion,
}: NameFieldsProps) {
  const parts = isSplit ? splitParts(splitPeople.length, outputCanvas) : [];

  return (
    <div className="name-fields">
      {values.map((entry, idx) => {
        const nameLabel = isSplit ? `Nama orang ${idx + 1}` : "Nama";
        const roleLabel = isSplit ? `Peran orang ${idx + 1}` : "Peran";
        const person = splitPeople[idx];
        const part = parts[idx];
        const crop =
          frame && isSplit && person && part
            ? personCrop(person, part, { width: frame.source_w, height: frame.source_h })
            : null;
        const missingName = entry.name.trim() === "" && entry.role.trim() !== "";

        return (
          <div key={idx} className="name-field-row">
            {frame && crop ? (
              <svg
                className="name-field-thumb"
                width={64}
                height={64}
                viewBox={`${crop.x} ${crop.y} ${crop.width} ${crop.height}`}
                aria-hidden="true"
              >
                <image href={frame.source_url} width={frame.source_w} height={frame.source_h} />
              </svg>
            ) : frame && !isSplit ? (
              <img className="name-field-thumb" src={frame.source_url} alt="" width={64} height={64} />
            ) : null}
            <div className="name-field-inputs">
              <label className="editor-field">
                <span>{nameLabel}</span>
                <input
                  type="text"
                  maxLength={NAME_TABLE.max_name}
                  value={entry.name}
                  onFocus={() => onFocusRow(idx)}
                  onChange={(e) => onChange(idx, { name: e.target.value })}
                />
              </label>
              <label className="editor-field">
                <span>{roleLabel}</span>
                <input
                  type="text"
                  maxLength={NAME_TABLE.max_role}
                  value={entry.role}
                  onFocus={() => onFocusRow(idx)}
                  onChange={(e) => onChange(idx, { role: e.target.value })}
                />
              </label>
              {missingName ? (
                <p role="alert" className="editor-field-error">
                  Isi nama dulu.
                </p>
              ) : null}
            </div>
          </div>
        );
      })}

      {suggestionsError ? (
        <p role="status" className="key-footnote">
          Daftar nama gagal dimuat.
        </p>
      ) : null}

      {!suggestionsError && suggestions.length > 0 ? (
        <div className="name-suggestions" role="group" aria-label="Pernah dipakai">
          <span className="key-footnote">Pernah dipakai</span>
          <div className="name-suggestion-chips">
            {suggestions.map((item) => {
              const key = `${item.name}|${item.role}`;
              const text = item.role ? `${item.name} (${item.role})` : item.name;
              return (
                <button
                  key={key}
                  type="button"
                  className="editor-btn"
                  onClick={() => onPickSuggestion(item)}
                >
                  {text}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
