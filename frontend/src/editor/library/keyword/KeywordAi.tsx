import { useMemo } from "react";
import { useChangeKeywordAi, useKeywordAi, type KeywordAiState } from "../../../api/keywords";
import type { DocContext, EditAction, EditDoc } from "../../doc";
import { aiKeywordChanges, keywordTexts, type AiKeywordChanges } from "../../keyword/keywordDoc";

const GROUP_LABEL = "Kata kunci dari AI";
const LOAD_FAILED = "Keadaan pencarian AI tidak bisa dimuat. Dicoba lagi sebentar lagi.";

export interface KeywordAiProps {
  clipId: string;
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

function readyText({ words, cleared, skipped }: AiKeywordChanges): string {
  const gone = cleared > 0 ? `, ${cleared} tanda otomatis dilepas` : "";
  const left = skipped > 0 ? `, ${skipped} baris dilewati karena teksnya berubah` : "";
  return `Usulan AI siap: ${words} kata${gone}${left}`;
}

/** What to say about a result that would change nothing. */
function settledText({ words, skipped, kept }: AiKeywordChanges): string {
  if (words > 0) return "Usulan AI sudah dipakai.";
  if (kept > 0) return "Tidak ada yang diubah: barisnya sudah Anda tandai.";
  if (skipped > 0) return "Usulan AI tidak cocok lagi karena teks barisnya sudah berubah.";
  return "AI tidak menemukan kata yang cocok.";
}

function searchLabel({ state, result }: KeywordAiState): string {
  if (state === "failed") return "Coba lagi";
  return result ? "Cari lagi" : "Cari dengan AI";
}

interface AiResultProps {
  changes: AiKeywordChanges;
  /** Whether taking the result would change the clip. */
  isOffered: boolean;
  disabled: boolean;
  onUse: () => void;
  onDiscard: () => void;
}

function AiResult({ changes, isOffered, disabled, onUse, onDiscard }: AiResultProps) {
  if (!isOffered) return <p className="key-footnote" role="status">{settledText(changes)}</p>;
  return (
    <>
      <p className="key-footnote" role="status">{readyText(changes)}</p>
      <div className="editor-lib-actions">
        <button type="button" className="editor-btn" disabled={disabled} onClick={onUse}>
          Pakai
        </button>
        <button type="button" className="editor-btn" disabled={disabled} onClick={onDiscard}>
          Buang
        </button>
      </div>
    </>
  );
}

/** Lets the AI look for keywords in the background. Nothing on the clip changes until "Pakai" is pressed. */
export function KeywordAi({ clipId, doc, ctx, locked, dispatch }: KeywordAiProps) {
  const query = useKeywordAi(clipId);
  const change = useChangeKeywordAi(clipId);
  const search = query.data;
  const result = search?.result ?? null;
  const changes = useMemo(() => (result ? aiKeywordChanges(doc, result, ctx) : null), [doc, result, ctx]);
  const loadError = query.isError ? <p className="editor-field-error" role="alert">{LOAD_FAILED}</p> : null;
  if (!search) return loadError ?? <p className="key-footnote">Memeriksa pencarian AI...</p>;

  const cancelOrDiscard = () => change.mutate(null);
  const alerts = (
    <>
      {change.error ? <p className="editor-field-error" role="alert">{change.error.message}</p> : null}
      {loadError}
    </>
  );
  if (search.state === "running") {
    return (
      <div className="keyword-panel" role="group" aria-label={GROUP_LABEL}>
        <p className="key-footnote" role="status">{`AI memeriksa ${search.checked} dari ${search.total} baris`}</p>
        {/* Stopping stays possible while the clip renders: it changes nothing and frees memory. */}
        <button type="button" className="editor-btn" disabled={change.isPending} onClick={cancelOrDiscard}>
          Batalkan
        </button>
        {alerts}
      </div>
    );
  }

  const isOffered = changes !== null && changes.doc !== doc;
  const disabled = locked || change.isPending;
  return (
    <div className="keyword-panel" role="group" aria-label={GROUP_LABEL}>
      {search.message ? <p className="editor-field-error" role="alert">{search.message}</p> : null}
      {result && changes ? (
        <AiResult
          changes={changes}
          isOffered={isOffered}
          disabled={disabled}
          onUse={() => dispatch({ type: "useAiKeywords", result })}
          onDiscard={cancelOrDiscard}
        />
      ) : null}
      {isOffered && search.state === "idle" ? null : (
        <button
          type="button"
          className="editor-btn"
          disabled={disabled}
          onClick={() => change.mutate(keywordTexts(doc, ctx))}
        >
          {searchLabel(search)}
        </button>
      )}
      {result ? null : (
        <p className="key-footnote">Berjalan di latar. Bisa beberapa menit untuk klip panjang.</p>
      )}
      {alerts}
    </div>
  );
}
