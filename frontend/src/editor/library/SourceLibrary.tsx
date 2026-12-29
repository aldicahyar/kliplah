import { useMemo } from "react";
import type { SourceInfo } from "../../api/projectSource";
import type { EditAction, EditDoc } from "../doc";
import { readSourceLabel, type SourceLabelTiming } from "../sourceLabel";
import { SourceLabelPresets } from "./SourceLabelPresets";
import { SourceNameField } from "./SourceNameField";

const TIMINGS: ReadonlyArray<{ id: SourceLabelTiming; label: string }> = [
  { id: "full", label: "Sepanjang klip" },
  { id: "end", label: "Di akhir klip" },
];

export interface SourceLibraryProps {
  /** Null for a compilation, whose parts come from several videos. */
  projectId: string | null;
  source: SourceInfo | null;
  doc: EditDoc;
  projectStyle: Record<string, unknown>;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

export function SourceLibrary({ projectId, source, doc, projectStyle, locked, dispatch }: SourceLibraryProps) {
  const style = useMemo(() => readSourceLabel(doc.style, projectStyle), [doc.style, projectStyle]);
  if (projectId === null) {
    return (
      <div className="editor-lib-section">
        <h2 className="editor-lib-heading caps">Sumber</h2>
        <p className="key-footnote">
          Klip gabungan berisi beberapa video, jadi label sumber belum tersedia.
        </p>
      </div>
    );
  }
  if (!source) return <p className="key-footnote">Memuat sumber...</p>;

  return (
    <div className="editor-lib-section">
      <h2 className="editor-lib-heading caps">Sumber</h2>
      <SourceNameField key={projectId} projectId={projectId} source={source} locked={locked} />

      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={doc.source_label_on}
          disabled={locked}
          onChange={(e) => dispatch({ type: "setSourceOption", key: "source_label_on", on: e.target.checked })}
        />
        <span>Tampilkan di video</span>
      </label>
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={doc.source_credit_on}
          disabled={locked}
          onChange={(e) => dispatch({ type: "setSourceOption", key: "source_credit_on", on: e.target.checked })}
        />
        <span>Tulis di caption</span>
      </label>
      {source.credit_text ? <p className="source-credit">{source.credit_text}</p> : null}

      {doc.source_label_on ? (
        <>
          <fieldset className="source-timing" disabled={locked}>
            <legend>Kapan tampil</legend>
            {TIMINGS.map(({ id, label }) => (
              <label key={id} className="editor-check-row">
                <input
                  type="radio"
                  name="source-label-timing"
                  checked={style.timing === id}
                  onChange={() => dispatch({ type: "setSourceLabel", patch: { timing: id } })}
                />
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
          <SourceLabelPresets
            labelText={source.label_text}
            style={style}
            locked={locked}
            dispatch={dispatch}
          />
        </>
      ) : null}
    </div>
  );
}
