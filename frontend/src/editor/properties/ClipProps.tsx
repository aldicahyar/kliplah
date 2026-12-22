import { useState } from "react";
import type { ClipPiece, ClipWithStyleOut } from "../../api/clips";
import { ClipTrimControls } from "../../components/ClipTrimControls";
import { normalizeClipPieces, type TranscriptSentence } from "../../lib/clipPreview";
import { nudgeBound, toPatchPieces, type TrimEdge, type TrimStep } from "../../lib/clipTrim";
import { formatClock } from "../../lib/subtitleEdit";
import type { DocContext, EditAction, EditDoc } from "../doc";
import type { TrimResult } from "../useEditorDoc";
import { AudioMixProps } from "./AudioMixProps";

export interface ClipPropsView {
  clip: ClipWithStyleOut;
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  trimPending: boolean;
  sentences: TranscriptSentence[];
  sourceDuration: number | null;
  projectMinSec?: number | null;
  projectMaxSec?: number | null;
  trim: (pieces: ClipPiece[]) => Promise<TrimResult>;
  onOpenStyle: () => void;
  dispatch?: (a: EditAction) => void;
  preview?: (a: EditAction) => void;
  commit?: () => void;
  voiceLoudnessError?: boolean;
  onRetryVoiceLoudness?: () => void;
}

export function ClipProps({
  clip,
  doc,
  ctx,
  locked,
  trimPending,
  sentences,
  sourceDuration,
  projectMinSec = null,
  projectMaxSec = null,
  trim,
  onOpenStyle,
  preview,
  commit,
  voiceLoudnessError,
  onRetryVoiceLoudness,
}: ClipPropsView) {
  const [trimError, setTrimError] = useState<string | null>(null);
  const projectId = clip.project_id ?? "";
  const normalized = normalizeClipPieces(doc.pieces, projectId);

  const handleNudge = (edge: TrimEdge, step: TrimStep) => {
    if (locked || trimPending) return;
    const next = nudgeBound(normalized, edge, step, sentences, {
      durationSec: sourceDuration,
    });
    if (!next) return;
    setTrimError(null);
    void trim(toPatchPieces(doc.pieces, next) as ClipPiece[]).then(
      (res) => {
        if (res?.status === "failed") {
          setTrimError(res.message);
        }
      },
      (err: unknown) => {
        setTrimError(err instanceof Error ? err.message : "Gagal memangkas klip.");
      },
    );
  };

  const canReset =
    Boolean(clip.materials_stale) &&
    Array.isArray(clip.materials_pieces) &&
    clip.materials_pieces.length > 0;

  const handleReset = () => {
    if (!canReset || locked || trimPending || !clip.materials_pieces) return;
    const orig = normalizeClipPieces(clip.materials_pieces, projectId);
    if (orig.length === 0) return;
    setTrimError(null);
    void trim(toPatchPieces(clip.materials_pieces, orig) as ClipPiece[]).then(
      (res) => {
        if (res?.status === "failed") {
          setTrimError(res.message);
        }
      },
      (err: unknown) => {
        setTrimError(err instanceof Error ? err.message : "Gagal mengembalikan batas asli.");
      },
    );
  };

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Ringkasan klip</h2>
      <p className="key-footnote tabular">
        {`Durasi: ${formatClock(ctx.duration)} · ${doc.pieces.length} potongan`}
      </p>

      <ClipTrimControls
        pieces={normalized}
        sentences={sentences}
        durationSec={sourceDuration}
        projectMinSec={projectMinSec}
        projectMaxSec={projectMaxSec}
        onNudge={handleNudge}
        onReset={handleReset}
        canReset={canReset}
        error={trimError}
      />

      <button type="button" className="editor-btn" onClick={onOpenStyle}>
        Buka pengaturan Gaya
      </button>

      <AudioMixProps
        audio={doc.audio}
        locked={locked}
        preview={preview}
        commit={commit}
        voiceLoudnessError={voiceLoudnessError}
        onRetryVoiceLoudness={onRetryVoiceLoudness}
      />
    </div>
  );
}
