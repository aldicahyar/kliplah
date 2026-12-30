import { useMemo } from "react";
import type { SourceInfo } from "../../api/projectSource";
import { hasCardOutro } from "../bumper/bumperDoc";
import type { EditAction, EditDoc } from "../doc";
import { readSourceLabel } from "../sourceLabel";
import { SourceLabelPresets } from "./SourceLabelPresets";
import { SourceNameField } from "./SourceNameField";
import { SourceTimingPicker } from "./SourceTimingPicker";

export interface SourceLibraryProps {
  /** Null for a compilation, whose parts come from several videos. */
  projectId: string | null;
  source: SourceInfo | null;
  doc: EditDoc;
  projectStyle: Record<string, unknown>;
  durationS: number;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

export function SourceLibrary({
  projectId,
  source,
  doc,
  projectStyle,
  durationS,
  locked,
  dispatch,
}: SourceLibraryProps) {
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
          <SourceTimingPicker
            style={style}
            labelText={source.label_text}
            durationS={durationS}
            hasOutroCard={hasCardOutro(doc.bumpers)}
            locked={locked}
            onPick={(timing) =>
              dispatch({ type: "setSourceLabel", patch: { timing, start: null, end: null } })
            }
          />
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
