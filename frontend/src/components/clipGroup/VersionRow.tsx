import { useState, type ReactNode } from "react";
import type { ClipCrossItem } from "../../api/clips";
import { canvasFor } from "../../editor/canvas";
import { clipDurationSec } from "../../lib/clipTrim";
import { formatDuration, TotalWithBumpers } from "../ClipEntry";
import type { NormalizedPiece } from "../../lib/clipPreview";

export interface VersionRowProps {
  clip: ClipCrossItem;
  primary: ClipCrossItem;
  selected: boolean;
  onToggleSelect: (clipId: string) => void;
  focused?: boolean;
  highlighted?: boolean;
  leaving?: boolean;
  onFocus?: (clipId: string) => void;
  previewEnabled?: boolean;
  isPreviewOpen?: boolean;
  onTogglePreview?: (clipId: string) => void;
  trimPieces?: NormalizedPiece[];
  actions?: ReactNode;
  metaExtra?: ReactNode;
  footerExtra?: ReactNode;
}

/** Compact indented row for a clip version. Omits headline, score, reason, and any visible "Versi" label. */
export function VersionRow({
  clip,
  primary,
  selected,
  onToggleSelect,
  focused = false,
  highlighted = false,
  leaving = false,
  onFocus,
  previewEnabled = false,
  isPreviewOpen = false,
  onTogglePreview,
  trimPieces,
  actions,
  metaExtra,
  footerExtra,
}: VersionRowProps) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const clipCanvas = canvasFor(clip.aspect);
  const durationSec = trimPieces ? clipDurationSec(trimPieces) : clip.duration_sec;
  const durationLabel = formatDuration(durationSec);
  const hook = clip.hook_text?.trim() ?? "";
  const primaryHook = primary.hook_text?.trim() ?? "";
  const showDifferentHook = hook.length > 0 && hook !== primaryHook;

  const thumb = !thumbFailed ? (
    <img
      src={`/api/clips/${clip.id}/thumbnail`}
      alt={`Cuplikan ${clipCanvas.id}`}
      className="version-row-thumb-img"
      loading="lazy"
      onError={() => setThumbFailed(true)}
    />
  ) : (
    <span className="version-row-thumb-placeholder caps" aria-hidden="true">
      {clipCanvas.id}
    </span>
  );

  return (
    <article
      id={`clip-${clip.id}`}
      aria-label={`Versi ${clipCanvas.id}`}
      className={`version-row${leaving ? " clip-entry--leaving" : ""}${focused ? " is-focused" : ""}${highlighted ? " is-search-highlighted" : ""}`}
      data-focused={focused ? "true" : undefined}
      data-highlighted={highlighted ? "true" : undefined}
      aria-current={focused ? "true" : undefined}
      onClick={() => onFocus?.(clip.id)}
    >
      <div className="version-row-left">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggleSelect(clip.id)}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Pilih versi ${clipCanvas.id}`}
        />
        {previewEnabled ? (
          <button
            type="button"
            className="clip-thumb-trigger version-row-thumb"
            style={{ aspectRatio: `${clipCanvas.width} / ${clipCanvas.height}` }}
            aria-label={`Putar cuplikan sumber ${clipCanvas.id}`}
            aria-expanded={isPreviewOpen}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePreview?.(clip.id);
            }}
          >
            {thumb}
          </button>
        ) : (
          <div
            className="version-row-thumb"
            style={{ aspectRatio: `${clipCanvas.width} / ${clipCanvas.height}` }}
          >
            {thumb}
          </div>
        )}
      </div>

      <div className="version-row-body">
        <div className="version-row-meta">
          <span className="caps tabular">{clipCanvas.id}</span>
          <span className="tabular">{durationLabel}</span>
          <TotalWithBumpers clipS={durationSec} bumpers={clip.bumpers} />
          {metaExtra}
        </div>
        {showDifferentHook ? <p className="version-row-hook">{hook}</p> : null}
        {actions ? <div className="version-row-actions">{actions}</div> : null}
        {footerExtra ? <div className="version-row-footer">{footerExtra}</div> : null}
      </div>
    </article>
  );
}
