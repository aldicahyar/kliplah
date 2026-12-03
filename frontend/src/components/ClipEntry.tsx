import { useState, type ReactNode } from "react";
import type { ClipCrossItem } from "../api/clips";
import type { PlatformLimits } from "../api/system";

export interface ClipEntryProps {
  variant: "lead" | "compact";
  clip: ClipCrossItem;
  selected: boolean;
  onToggleSelect: (clipId: string) => void;
  focused?: boolean;
  rejected?: boolean;
  onFocus?: (clipId: string) => void;
  onHookChange?: (clipId: string, hookText: string) => void;
  hookDisabled?: boolean;
  platformLimits?: PlatformLimits;
  actions?: ReactNode;
  metaExtra?: ReactNode;
  footerExtra?: ReactNode;
}

const PLATFORM_LABELS: Array<{ key: keyof PlatformLimits; label: string }> = [
  { key: "tiktok", label: "TIKTOK" },
  { key: "reels", label: "REELS" },
  { key: "shorts", label: "SHORTS" },
];

function buildDurationWarning(
  durationSec: number,
  platformLimits?: PlatformLimits,
): string | null {
  if (!platformLimits || !Number.isFinite(durationSec)) {
    return null;
  }
  const exceeded: Array<{ label: string; maxSec: number; estimated: boolean }> = [];
  for (const { key, label } of PLATFORM_LABELS) {
    const limit = platformLimits[key];
    if (limit && durationSec > limit.max_sec) {
      exceeded.push({
        label,
        maxSec: Math.round(limit.max_sec),
        estimated: limit.estimated,
      });
    }
  }
  if (exceeded.length === 0) {
    return null;
  }
  const prefix = exceeded.some((item) => item.estimated)
    ? "MELEBIHI PERKIRAAN"
    : "MELEBIHI BATAS";
  const details = exceeded.map((item) => `${item.label} ${item.maxSec}D`).join(" · ");
  return `${prefix} ${details}`;
}

function formatTimecode(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "00:00";
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 dtk";
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded} dtk`;
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return s > 0 ? `${m}m ${s}d` : `${m}m`;
}

function extractTimecodeRange(pieces: ClipCrossItem["pieces"]): string | null {
  if (!Array.isArray(pieces) || pieces.length === 0) return null;
  const first = pieces[0] as Record<string, unknown>;
  const last = pieces[pieces.length - 1] as Record<string, unknown>;
  const start = typeof first.start_sec === "number" ? first.start_sec : typeof first.start === "number" ? first.start : null;
  const end = typeof last.end_sec === "number" ? last.end_sec : typeof last.end === "number" ? last.end : null;
  if (start === null || end === null) return null;
  return `${formatTimecode(start)}–${formatTimecode(end)}`;
}

/** Editorial clip entry without video player (lead story or compact row). */
export function ClipEntry({
  variant,
  clip,
  selected,
  onToggleSelect,
  focused = false,
  rejected = false,
  onFocus,
  onHookChange,
  hookDisabled = false,
  platformLimits,
  actions,
  metaExtra,
  footerExtra,
}: ClipEntryProps) {
  const [thumbFailed, setThumbFailed] = useState(false);

  const headline = clip.hook_text?.trim() || "Klip tanpa judul";
  const scoreDisplay = Math.round(clip.score);
  const durationLabel = formatDuration(clip.duration_sec);
  const timecodeRange = extractTimecodeRange(clip.pieces);
  const captionLabel = timecodeRange ? `${timecodeRange} · ${durationLabel}` : durationLabel;
  const hookOptions = Array.isArray(clip.hook_options) ? clip.hook_options.filter(Boolean) : [];
  const modelLabel = clip.generated_by_model?.trim();
  const durationWarning = buildDurationWarning(clip.duration_sec, platformLimits);

  return (
    <article
      className={`clip-entry clip-entry--${variant}${rejected ? " clip-entry--rejected" : ""}${focused ? " is-focused" : ""}`}
      data-focused={focused ? "true" : undefined}
      aria-current={focused ? "true" : undefined}
      onClick={() => onFocus?.(clip.id)}
    >
      <div className="clip-margin-col">
        {variant === "lead" ? (
          <div className="clip-lead-score-wrap">
            <div className="clip-score-block" aria-label={`Skor klip ${scoreDisplay}`}>
              <span className="clip-score-num tabular">{scoreDisplay}</span>
              <span className="caps clip-score-label">SKOR</span>
            </div>
            <label className="clip-check-label">
              <input
                type="checkbox"
                checked={selected}
                onChange={() => onToggleSelect(clip.id)}
                onClick={(e) => e.stopPropagation()}
                aria-label={`Pilih klip ${headline}`}
              />
              <span className="caps">Pilih</span>
            </label>
          </div>
        ) : (
          <div className="clip-compact-score-wrap">
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect(clip.id)}
              onClick={(e) => e.stopPropagation()}
              aria-label={`Pilih klip ${headline}`}
            />
            <span className="clip-compact-score tabular" aria-label={`Skor klip ${scoreDisplay}`}>
              {scoreDisplay}
            </span>
          </div>
        )}

        <figure className="clip-thumb-figure">
          <div className="clip-thumb-frame">
            {!thumbFailed ? (
              <img
                src={`/api/clips/${clip.id}/thumbnail`}
                alt={`Cuplikan ${headline}`}
                className="clip-thumb-img"
                loading="lazy"
                onError={() => setThumbFailed(true)}
              />
            ) : (
              <div className="clip-thumb-placeholder" aria-hidden="true">
                <span className="caps">9:16</span>
                <span className="tabular">{durationLabel}</span>
              </div>
            )}
          </div>
          <figcaption className="clip-thumb-caption tabular">{captionLabel}</figcaption>
        </figure>
      </div>

      <div className="clip-body-col">
        <div className="byline">
          {clip.project_title ? <span className="caps">{clip.project_title}</span> : null}
          {clip.project_content_type ? (
            <span className="caps">{clip.project_content_type}</span>
          ) : null}
          {clip.category ? <span className="caps">{clip.category}</span> : null}
          <span className="tabular">{durationLabel}</span>
          {modelLabel ? (
            <span className="caps clip-model-tag">{`MODEL: ${modelLabel.toUpperCase()}`}</span>
          ) : null}
          {metaExtra}
        </div>

        {durationWarning ? (
          <p className="caps clip-duration-warning">{durationWarning}</p>
        ) : null}

        <h3 className={`clip-headline${rejected ? " clip-title-rejected" : ""}`}>{headline}</h3>

        {clip.reason ? <p className="standfirst">{clip.reason}</p> : null}

        {onHookChange && hookOptions.length > 0 ? (
          <div className="hook-picker" role="group" aria-label="Pilihan hook">
            <span className="caps hook-picker-label">Pilihan hook</span>
            <div className="hook-options">
              {hookOptions.map((option) => {
                const isActive = option === clip.hook_text;
                return (
                  <button
                    key={option}
                    type="button"
                    className={`hook-option${isActive ? " is-active" : ""}`}
                    aria-pressed={isActive}
                    disabled={hookDisabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isActive) {
                        onHookChange(clip.id, option);
                      }
                    }}
                  >
                    {option}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {actions ? <div className="clip-actions">{actions}</div> : null}
        {footerExtra ? <div className="clip-footer-extra">{footerExtra}</div> : null}
      </div>
    </article>
  );
}
