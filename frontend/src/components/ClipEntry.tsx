import { useState, type ReactNode } from "react";
import type { ClipCrossItem, PlatformName } from "../api/clips";
import { useProjectTranscript } from "../api/projects";
import type { PlatformLimits } from "../api/system";
import type { CaptionLanguages } from "../editor/captionLanguage";
import { bumperLength } from "../editor/bumper/bumperDoc";
import { canvasFor } from "../editor/canvas";
import { titleLanguage } from "../editor/keyword/keywordDoc";
import { titleMarks } from "../editor/keyword/titleMarks";
import { MarkedText } from "../editor/stage/MarkedText";
import { formatModelLabel } from "../lib/aiReport";
import {
  buildHookTextShadow,
  readSubtitleLines,
  resolveHookOverlayStyle,
  resolveSubtitleOverlayStyle,
  type NormalizedPiece,
  type TranscriptSentence,
} from "../lib/clipPreview";
import { clipCredit } from "../lib/clipCredit";
import { clipDurationSec, type TrimEdge, type TrimStep } from "../lib/clipTrim";
import { CaptionEditor, type CaptionField } from "./CaptionEditor";
import type { PlayerCommand } from "./ClipSourcePlayer";
import { ClipTrimControls } from "./ClipTrimControls";
import { HookEditor } from "./HookEditor";
import { ReviewClipPlayer } from "./ReviewClipPlayer";

export interface ClipEntryProps {
  variant: "lead" | "compact";
  clip: ClipCrossItem;
  selected: boolean;
  onToggleSelect: (clipId: string) => void;
  focused?: boolean;
  highlighted?: boolean;
  rejected?: boolean;
  leaving?: boolean;
  onFocus?: (clipId: string) => void;
  onHookChange?: (clipId: string, hookText: string) => void;
  hookDisabled?: boolean;
  hookError?: string | null;
  hookEditing?: boolean;
  onStartHookEdit?: (clipId: string) => void;
  onCancelHookEdit?: () => void;
  captionsOpen?: boolean;
  onToggleCaptions?: (clipId: string) => void;
  onCaptionSave?: (
    clipId: string,
    platform: PlatformName,
    field: CaptionField,
    value: string | string[],
  ) => void;
  captionError?: string | null;
  previewEnabled?: boolean;
  projectRanges?: number[][] | null;
  projectStyle?: Record<string, unknown> | null;
  projectLanguages?: CaptionLanguages | null;
  isPreviewOpen?: boolean;
  onTogglePreview?: (clipId: string) => void;
  playerCommand?: PlayerCommand | null;
  platformLimits?: PlatformLimits;
  trimPieces?: NormalizedPiece[];
  projectDurationSec?: number | null;
  projectMinClipSec?: number | null;
  projectMaxClipSec?: number | null;
  onTrimNudge?: (
    clip: ClipCrossItem,
    edge: TrimEdge,
    step: TrimStep,
    sentences: TranscriptSentence[],
    durationSec: number | null,
  ) => void;
  onTrimReset?: (clip: ClipCrossItem) => void;
  canTrimReset?: boolean;
  trimError?: string | null;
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

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 dtk";
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded} dtk`;
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return s > 0 ? `${m}m ${s}d` : `${m}m`;
}

/** The length of the finished video, only for clips with an intro or outro. */
export function TotalWithBumpers({ clipS, bumpers }: { clipS: number; bumpers: ClipCrossItem["bumpers"] }) {
  const added = bumperLength(bumpers);
  return added > 0 ? <span className="tabular">{`${formatDuration(clipS + added)} dengan bumper`}</span> : null;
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
  highlighted = false,
  rejected = false,
  leaving = false,
  onFocus,
  onHookChange,
  hookDisabled = false,
  hookError = null,
  hookEditing = false,
  onStartHookEdit,
  onCancelHookEdit,
  captionsOpen = false,
  onToggleCaptions,
  onCaptionSave,
  captionError = null,
  previewEnabled = false,
  projectRanges = null,
  projectStyle = null,
  projectLanguages = null,
  isPreviewOpen = false,
  onTogglePreview,
  playerCommand = null,
  platformLimits,
  trimPieces,
  projectDurationSec = null,
  projectMinClipSec = null,
  projectMaxClipSec = null,
  onTrimNudge,
  onTrimReset,
  canTrimReset = false,
  trimError = null,
  actions,
  metaExtra,
  footerExtra,
}: ClipEntryProps) {
  const [thumbFailed, setThumbFailed] = useState(false);

  const headline = clip.hook_text?.trim() || "Klip tanpa judul";
  const effectiveDurationSec = trimPieces ? clipDurationSec(trimPieces) : clip.duration_sec;
  const effectivePieces = trimPieces ?? clip.pieces;
  const scoreDisplay = Math.round(clip.score);
  const durationLabel = formatDuration(effectiveDurationSec);
  const timecodeRange = extractTimecodeRange(effectivePieces as Array<Record<string, unknown>>);
  const captionLabel = timecodeRange ? `${timecodeRange} · ${durationLabel}` : durationLabel;
  const hookOptions = Array.isArray(clip.hook_options) ? clip.hook_options.filter(Boolean) : [];
  const modelLabel = formatModelLabel(clip.generated_by_model);
  const clipCanvas = canvasFor(clip.aspect);
  const durationWarning = buildDurationWarning(effectiveDurationSec + bumperLength(clip.bumpers), platformLimits);
  const hookStyle = resolveHookOverlayStyle(
    projectStyle,
    (clip.style_override as Record<string, unknown> | undefined) ?? null,
    clipCanvas,
  );
  const markedTitle = titleMarks(
    clip.hook_text ?? "",
    clip.hook_marks ?? [],
    hookStyle.markColor,
    titleLanguage(
      { subtitles: readSubtitleLines(clip.subtitles) },
      { language: null, captionLanguages: projectLanguages ?? undefined },
    ),
  );
  const showHookOverlay = previewEnabled && hookStyle.enabled && Boolean(clip.hook_text?.trim());

  return (
    <article
      id={`clip-${clip.id}`}
      className={`clip-entry clip-entry--${variant}${rejected ? " clip-entry--rejected" : ""}${leaving ? " clip-entry--leaving" : ""}${focused ? " is-focused" : ""}${highlighted ? " is-search-highlighted" : ""}`}
      data-focused={focused ? "true" : undefined}
      data-highlighted={highlighted ? "true" : undefined}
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
          {previewEnabled ? (
            <button
              type="button"
              className="clip-thumb-trigger"
              aria-label={`Putar cuplikan sumber ${headline}`}
              aria-expanded={isPreviewOpen}
              onClick={(e) => {
                e.stopPropagation();
                onTogglePreview?.(clip.id);
              }}
            >
              <div className="clip-thumb-frame">
                {!thumbFailed ? (
                  <div
                    className="clip-thumb-media"
                    style={{ aspectRatio: `${clipCanvas.width} / ${clipCanvas.height}` }}
                  >
                    <img
                      src={`/api/clips/${clip.id}/thumbnail`}
                      alt={`Cuplikan ${headline}`}
                      className="clip-thumb-img"
                      loading="lazy"
                      onError={() => setThumbFailed(true)}
                    />
                    {showHookOverlay ? (
                      <span
                        className="clip-hook-overlay"
                        aria-hidden="true"
                        style={{
                          top: `${hookStyle.topPct}%`,
                          color: hookStyle.color,
                          textShadow: buildHookTextShadow(
                            hookStyle.outlineColor,
                            hookStyle.outlineWidthPx,
                          ),
                        }}
                      >
                        <MarkedText text={clip.hook_text} marks={markedTitle} />
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <div className="clip-thumb-placeholder" aria-hidden="true">
                    <span className="caps">{clipCanvas.id}</span>
                    <span className="tabular">{durationLabel}</span>
                  </div>
                )}
              </div>
            </button>
          ) : (
            <div className="clip-thumb-frame">
              {!thumbFailed ? (
                <div
                  className="clip-thumb-media"
                  style={{ aspectRatio: `${clipCanvas.width} / ${clipCanvas.height}` }}
                >
                  <img
                    src={`/api/clips/${clip.id}/thumbnail`}
                    alt={`Cuplikan ${headline}`}
                    className="clip-thumb-img"
                    loading="lazy"
                    onError={() => setThumbFailed(true)}
                  />
                </div>
              ) : (
                <div className="clip-thumb-placeholder" aria-hidden="true">
                  <span className="caps">{clipCanvas.id}</span>
                  <span className="tabular">{durationLabel}</span>
                </div>
              )}
            </div>
          )}
          <figcaption className="clip-thumb-caption tabular">{captionLabel}</figcaption>
          {showHookOverlay ? (
            <div className="clip-hook-caption">Perkiraan tampilan hook</div>
          ) : null}
        </figure>
      </div>

      <div className="clip-body-col">
        <div className="byline">
          {clip.project_title ? <span className="caps">{clip.project_title}</span> : null}
          {clip.project_content_type ? (
            <span className="caps">{clip.project_content_type}</span>
          ) : null}
          {clip.category ? <span className="caps">{clip.category}</span> : null}
          <span className="caps tabular">{clipCanvas.id}</span>
          <span className="tabular">{durationLabel}</span>
          <TotalWithBumpers clipS={effectiveDurationSec} bumpers={clip.bumpers} />
          {modelLabel ? (
            <span className="caps clip-model-tag">{modelLabel}</span>
          ) : null}
          {metaExtra}
        </div>

        {durationWarning ? (
          <p className="caps clip-duration-warning">{durationWarning}</p>
        ) : null}

        <h3 className={`clip-headline${rejected ? " clip-title-rejected" : ""}`}>{headline}</h3>

        {clip.reason ? <p className="standfirst">{clip.reason}</p> : null}

        {onHookChange ? (
          <HookEditor
            hookText={clip.hook_text ?? ""}
            hookOptions={hookOptions}
            edited={(clip.edited_fields ?? []).includes("hook_text")}
            disabled={hookDisabled}
            error={hookError}
            editing={hookEditing}
            onStartEdit={() => onStartHookEdit?.(clip.id)}
            onCancel={() => onCancelHookEdit?.()}
            onSave={(text) => {
              onCancelHookEdit?.();
              if (text !== (clip.hook_text ?? "")) {
                onHookChange(clip.id, text);
              }
            }}
            onPickOption={(option) => {
              onCancelHookEdit?.();
              onHookChange(clip.id, option);
            }}
          />
        ) : null}

        {onCaptionSave ? (
          <CaptionEditor
            captions={clip.captions ?? {}}
            editedFields={clip.edited_fields ?? []}
            open={captionsOpen}
            onToggle={() => onToggleCaptions?.(clip.id)}
            onSave={(platform, field, value) => onCaptionSave(clip.id, platform, field, value)}
            error={captionError}
            credit={clipCredit(clip)}
          />
        ) : null}

        {previewEnabled && isPreviewOpen && clip.project_id ? (
          <ReviewClipPlayer
            clipId={clip.id}
            projectId={clip.project_id}
            aspect={clip.aspect}
            pieces={effectivePieces}
            projectRanges={projectRanges}
            hookText={clip.hook_text}
            hookMarks={clip.hook_marks}
            hookStyle={hookStyle}
            layoutSegments={clip.layout_segments}
            autoLayoutSegments={(clip as { auto_layout_segments?: unknown }).auto_layout_segments}
            subtitles={clip.subtitles}
            captionLanguages={projectLanguages}
            overlays={clip.overlays}
            subtitleStyle={resolveSubtitleOverlayStyle(
              projectStyle,
              (clip.style_override as Record<string, unknown> | undefined) ?? null,
              clipCanvas,
            )}
            durationSec={effectiveDurationSec}
            playerCommand={playerCommand}
            trimSlot={
              clip.kind === "single" && onTrimNudge && trimPieces ? (
                <ClipTrimSection
                  clip={clip}
                  pieces={trimPieces}
                  projectDurationSec={projectDurationSec}
                  projectMinClipSec={projectMinClipSec}
                  projectMaxClipSec={projectMaxClipSec}
                  onTrimNudge={onTrimNudge}
                  onTrimReset={onTrimReset}
                  canTrimReset={canTrimReset}
                  trimError={trimError}
                />
              ) : null
            }
            onClose={() => onTogglePreview?.(clip.id)}
          />
        ) : null}

        {actions ? <div className="clip-actions">{actions}</div> : null}
        {footerExtra ? <div className="clip-footer-extra">{footerExtra}</div> : null}
      </div>
    </article>
  );
}

function ClipTrimSection({
  clip,
  pieces,
  projectDurationSec,
  projectMinClipSec,
  projectMaxClipSec,
  onTrimNudge,
  onTrimReset,
  canTrimReset,
  trimError,
}: {
  clip: ClipCrossItem;
  pieces: NormalizedPiece[];
  projectDurationSec: number | null;
  projectMinClipSec: number | null;
  projectMaxClipSec: number | null;
  onTrimNudge: NonNullable<ClipEntryProps["onTrimNudge"]>;
  onTrimReset?: ClipEntryProps["onTrimReset"];
  canTrimReset: boolean;
  trimError: string | null;
}) {
  const transcriptQuery = useProjectTranscript(clip.project_id ?? "", Boolean(clip.project_id));
  const sentences = transcriptQuery.data?.sentences ?? [];
  const durationSec =
    typeof transcriptQuery.data?.duration === "number"
      ? transcriptQuery.data.duration
      : projectDurationSec;

  return (
    <ClipTrimControls
      pieces={pieces}
      sentences={sentences}
      durationSec={durationSec}
      projectMinSec={projectMinClipSec}
      projectMaxSec={projectMaxClipSec}
      onNudge={(edge, step) => onTrimNudge(clip, edge, step, sentences, durationSec)}
      onReset={() => onTrimReset?.(clip)}
      canReset={canTrimReset}
      error={trimError}
    />
  );
}
