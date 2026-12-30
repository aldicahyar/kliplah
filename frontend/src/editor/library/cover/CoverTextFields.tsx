import type { CoverMaterials } from "../../../api/cover";
import { COVER_TABLE, type CoverSpec } from "../../cover/coverDoc";
import type { EditAction } from "../../doc";
import { AI_WRITING, WRITING_STOPPED } from "./coverTexts";
import { CoverError, CoverStatus } from "./CoverNotes";
import { useCoverTask } from "./useCoverTask";

export interface CoverTextFieldsProps {
  clipId: string;
  cover: CoverSpec | null;
  texts: CoverMaterials["texts"] | undefined;
  unreachable: boolean;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

interface TextFieldProps extends Pick<CoverTextFieldsProps, "cover" | "dispatch" | "preview" | "commit"> {
  part: "text" | "small_text";
  label: string;
  options: string[];
}

/** One text of the cover, with what AI suggests for it; a suggestion is only used when it is picked. */
function TextField({ part, label, options, cover, dispatch, preview, commit }: TextFieldProps) {
  const value = cover?.[part] ?? "";
  return (
    <>
      <label className="editor-field">
        <span>{label}</span>
        <input
          type="text"
          value={value}
          maxLength={COVER_TABLE.limits[part]}
          disabled={cover === null}
          onChange={(e) => preview({ type: "patchCover", patch: { [part]: e.target.value } })}
          onBlur={commit}
        />
      </label>
      {options.length > 0 ? (
        <div className="editor-preset-list" role="group" aria-label={`Pilihan ${label.toLowerCase()}`}>
          {options.map((option) => (
            <button
              key={option}
              type="button"
              className={`editor-preset-btn${option === value ? " is-active" : ""}`}
              aria-pressed={option === value}
              disabled={cover === null}
              onClick={() => dispatch({ type: "patchCover", patch: { [part]: option } })}
            >
              {option}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function CoverTextFields({
  clipId, cover, texts, unreachable, dispatch, preview, commit,
}: CoverTextFieldsProps) {
  const writing = useCoverTask({ clipId, job: "texts", part: texts, unreachable, stoppedText: WRITING_STOPPED });
  const edit = { cover, dispatch, preview, commit };
  const hasOptions = Boolean(texts && texts.main.length + texts.small.length > 0);
  return (
    <>
      <button type="button" className="editor-btn" disabled={writing.running} onClick={writing.start}>
        {hasOptions ? "Teks baru" : "Buat teks dengan AI"}
      </button>
      <CoverStatus text={writing.running ? AI_WRITING : null} />
      <CoverError text={writing.error} />
      {cover === null ? <p className="key-footnote">Pilih gambar dulu.</p> : null}
      <TextField {...edit} part="text" label="Teks utama" options={texts?.main ?? []} />
      <TextField {...edit} part="small_text" label="Teks kecil" options={texts?.small ?? []} />
      {texts?.note ? <p className="key-footnote">{texts.note}</p> : null}
    </>
  );
}
