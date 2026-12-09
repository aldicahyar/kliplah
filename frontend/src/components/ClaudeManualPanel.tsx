import { useState } from "react";
import { ApiError } from "../api/client";
import {
  useMomentsExport,
  useMomentsFinish,
  useMomentsImport,
  type ProjectSummary,
} from "../api/projects";
import { LoadingRule } from "./LoadingRule";
import { StatusNotice } from "./StatusNotice";

export interface ClaudeManualPanelProps {
  project: ProjectSummary;
}

/** Conditional editorial panel for `claude_manual` projects: export prompts, paste replies, and finish moments. */
export function ClaudeManualPanel({ project }: ClaudeManualPanelProps) {
  const isAwaiting = project.status === "awaiting_moments";
  const [expanded, setExpanded] = useState(isAwaiting);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [copiedPart, setCopiedPart] = useState<number | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [importedParts, setImportedParts] = useState<number[]>([]);
  const [missingParts, setMissingParts] = useState<number[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [needsAllowMissing, setNeedsAllowMissing] = useState(false);

  const isOpen = isAwaiting || expanded;
  const {
    data: parts,
    isLoading,
    isError,
    error,
    refetch,
  } = useMomentsExport(project.id, isOpen);

  const importMutation = useMomentsImport(project.id);
  const finishMutation = useMomentsFinish(project.id);

  if (project.moment_source !== "claude_manual") {
    return null;
  }

  if (!isAwaiting && !expanded) {
    return (
      <div className="proj-actions">
        <button
          type="button"
          className="link-act is-sub"
          onClick={() => setExpanded(true)}
        >
          Buka panel Claude manual
        </button>
      </div>
    );
  }

  const handleCopyPrompt = async (partNumber: number, text: string) => {
    setCopyNotice(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedPart(partNumber);
        return;
      }
      setCopyNotice("Clipboard tidak tersedia; salin teks prompt secara manual.");
    } catch {
      setCopyNotice("Gagal menyalin ke clipboard; salin teks prompt secara manual.");
    }
  };

  const handleImportPart = async (partNumber: number) => {
    setImportError(null);
    const text = (drafts[partNumber] ?? "").trim();
    if (!text) {
      setImportError(`Tempel JSON balasan Claude untuk Bagian ${partNumber} terlebih dahulu.`);
      return;
    }
    try {
      const result = await importMutation.mutateAsync({ part: partNumber, text });
      setImportedParts(result.imported);
      setMissingParts(result.missing);
      setNeedsAllowMissing(false);
      setFinishError(null);
    } catch (err) {
      setImportError(
        err instanceof ApiError
          ? err.message
          : "Gagal mengimpor bagian momen dari JSON balasan.",
      );
    }
  };

  const handleFinish = async (allowMissing = false) => {
    setFinishError(null);
    try {
      await finishMutation.mutateAsync({ allowMissing });
      setNeedsAllowMissing(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setNeedsAllowMissing(true);
        setFinishError(err.message);
        return;
      }
      setFinishError(
        err instanceof ApiError
          ? err.message
          : "Gagal menyelesaikan impor momen.",
      );
    }
  };

  return (
    <section className="claude-panel" aria-label="Panel salin-tempel Claude manual">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="caps">Claude Manual</div>
          <p className="section-deck">
            Salin setiap bagian prompt ke Claude, tempel JSON balasannya, lalu selesaikan impor.
          </p>
        </div>
        {!isAwaiting ? (
          <button
            type="button"
            className="link-act is-sub"
            onClick={() => setExpanded(false)}
          >
            Tutup panel
          </button>
        ) : null}
      </div>

      {isLoading ? <LoadingRule label="Memuat bagian prompt Claude" /> : null}

      {isError ? (
        <StatusNotice
          role="alert"
          title="GAGAL MEMUAT PROMPT"
          message={
            error instanceof ApiError
              ? error.message
              : "Bagian prompt belum dapat dimuat."
          }
          action={
            <button type="button" className="link-act" onClick={() => void refetch()}>
              Muat ulang
            </button>
          }
        />
      ) : null}

      {copyNotice ? <p className="section-deck" role="status">{copyNotice}</p> : null}
      {importError ? <StatusNotice role="alert" title="GAGAL IMPOR BAGIAN" message={importError} /> : null}
      {finishError ? (
        <StatusNotice
          role="alert"
          title="IMPOR BELUM LENGKAP"
          message={finishError}
          action={
            needsAllowMissing ? (
              <button
                type="button"
                className="link-act"
                onClick={() => void handleFinish(true)}
                disabled={finishMutation.isPending}
              >
                Selesaikan dengan bagian yang ada
              </button>
            ) : undefined
          }
        />
      ) : null}

      {parts && parts.length > 0 ? (
        <>
          {parts.map((part) => {
            const isImported = importedParts.includes(part.part);
            const isMissing = missingParts.includes(part.part);
            const statusText = isImported
              ? "SUDAH DIIMPOR"
              : isMissing
                ? "BELUM DIIMPOR"
                : "BELUM DIIMPOR";

            return (
              <div key={part.part} className="claude-part">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="caps">
                    Bagian {part.part} dari {part.of}
                  </span>
                  <span className="caps">{statusText}</span>
                </div>

                <div className="proj-actions" style={{ marginTop: 4 }}>
                  <button
                    type="button"
                    className="link-act"
                    onClick={() => void handleCopyPrompt(part.part, part.text)}
                  >
                    {copiedPart === part.part ? "Tersalin" : "Salin prompt"}
                  </button>
                  <span className="key-footnote">{part.filename}</span>
                </div>

                <label htmlFor={`claude-json-${project.id}-${part.part}`} className="caps">
                  Tempel JSON balasan
                </label>
                <textarea
                  id={`claude-json-${project.id}-${part.part}`}
                  aria-label={`Tempel JSON balasan untuk Bagian ${part.part}`}
                  className="editorial-textarea"
                  value={drafts[part.part] ?? ""}
                  onChange={(event) =>
                    setDrafts((prev) => ({ ...prev, [part.part]: event.target.value }))
                  }
                  placeholder='{"moments": [...]}'
                />

                <div>
                  <button
                    type="button"
                    className="link-act"
                    onClick={() => void handleImportPart(part.part)}
                    disabled={importMutation.isPending}
                  >
                    Impor bagian
                  </button>
                </div>
              </div>
            );
          })}

          <div className="proj-actions">
            <button
              type="button"
              className="btn-signal"
              onClick={() => void handleFinish(false)}
              disabled={finishMutation.isPending}
            >
              Selesaikan impor momen
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
