import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ApiError } from "../api/client";
import {
  useCancelProject,
  useDeleteProject,
  useApplyFrameMode,
  useReanalyzeMoments,
  useRetryProject,
  useUpdateClipBounds,
  type ProjectSummary,
} from "../api/projects";
import {
  isJobProgressMeasured,
  parseProgressDetail,
  type ProgressDetail,
} from "../lib/activity";
import {
  FRAME_MODE_OPTIONS,
  PROJECT_STATUS_LABELS,
  STAGES_ORDER,
  STAGE_LABELS,
  formatBytesMb,
  formatClipCountsSentence,
  formatDownloadSpeed,
  formatElapsedSince,
  formatFrameMode,
  formatRangeLabel,
  formatStageDuration,
  formatStallNotice,
  formatTimecode,
} from "../lib/format";
import { EditorialDropdown } from "./EditorialDropdown";
import { ClaudeManualPanel } from "./ClaudeManualPanel";
import { ConfirmBar } from "./ConfirmBar";
import { ConfirmDialog } from "./ConfirmDialog";
import { RestoreButton } from "./RestoreButton";
import { useCancelRestore } from "../api/storage";
import { EditorialProgressBar } from "./EditorialProgressBar";
import { StageStepsPanel } from "./StageStepsPanel";
import { StatusNotice } from "./StatusNotice";
import { describeAiReport, momentsProgressText } from "../lib/aiReport";
import { formatEta, formatStepDuration, stallThresholdSec } from "../lib/steps";
import { useTweenedNumber } from "../lib/useTweenedNumber";

export interface ProjectRowProps {
  project: ProjectSummary;
  highlighted?: boolean;
}

const URL_ONLY_RE = /^https?:\/\/\S+$/i;
const PROGRESS_REPORTING_STAGES = new Set(["ingest", "transcribe", "translate", "moments"]);
const NON_PROGRESS_STAGES = new Set(["audio", "signals", "prepare"]);

function resolveProjectTitle(project: ProjectSummary): string {
  const raw = project.title?.trim() ?? "";
  const yt = project.youtube_url?.trim() ?? "";
  if (raw && raw !== yt && !URL_ONLY_RE.test(raw)) {
    return raw;
  }
  const filename = project.original_filename?.trim();
  if (filename) {
    return filename;
  }
  return project.source_type === "youtube" ? "Memuat judul..." : "Project tanpa judul";
}

function getSourceLabel(project: ProjectSummary): string {
  if (project.source_type === "youtube") {
    return project.ranges && project.ranges.length > 0 ? "YouTube Rentang" : "YouTube";
  }
  return "File Lokal";
}

function getMomentSourceLabel(momentSource: string): string {
  if (momentSource === "claude_manual") {
    return "Claude Manual";
  }
  if (momentSource === "api") {
    return "API";
  }
  return "Ollama";
}

function buildProgressDetailText(
  activeStage: string,
  detail: ProgressDetail | null,
  progressPct: number | null,
): string {
  const stageLabel = STAGE_LABELS[activeStage] ?? activeStage;

  if (
    activeStage === "moments" &&
    typeof detail?.part === "number" &&
    typeof detail?.total_parts === "number" &&
    detail.total_parts > 0
  ) {
    return momentsProgressText(detail);
  }

  if (activeStage === "ingest" && detail) {
    if (detail.phase === "merging") {
      return `Menggabungkan video & audio · ${progressPct ?? 95}%`;
    }
    const parts: string[] = [];
    if (
      detail.phase === "range" &&
      typeof detail.part === "number" &&
      typeof detail.total_parts === "number" &&
      detail.total_parts > 0
    ) {
      parts.push(`Bagian ${detail.part}/${detail.total_parts}`);
    }
    if (detail.phase === "downloading") {
      parts.push("Mengunduh");
    }
    if (progressPct !== null) {
      parts.push(`${progressPct}%`);
    }
    const hasKnownTotal = typeof detail.total_bytes === "number" && detail.total_bytes > 0;
    if (
      typeof detail.downloaded_bytes === "number" &&
      (detail.downloaded_bytes > 0 || hasKnownTotal)
    ) {
      const sizeLabel = hasKnownTotal
        ? `${formatBytesMb(detail.downloaded_bytes)} / ${formatBytesMb(detail.total_bytes!)}`
        : formatBytesMb(detail.downloaded_bytes);
      parts.push(sizeLabel);
    }
    if (
      detail.phase === "downloading" ||
      (detail.phase === "range" &&
        (typeof detail.downloaded_bytes === "number" || detail.speed_bps !== undefined))
    ) {
      parts.push(formatDownloadSpeed(detail.speed_bps));
    }
    if (
      typeof detail.eta_sec === "number" &&
      Number.isFinite(detail.eta_sec) &&
      detail.eta_sec >= 0
    ) {
      parts.push(`sisa ${formatStageDuration(detail.eta_sec)}`);
    }
    if (parts.length > 0) {
      return parts.join(" · ");
    }
  }

  if (progressPct !== null) {
    return `${stageLabel} · ${progressPct}%`;
  }
  if (NON_PROGRESS_STAGES.has(activeStage)) {
    return "Tahap ini tidak melaporkan persen";
  }
  return `${stageLabel} sedang berjalan`;
}

function findHeaviestStage(project: ProjectSummary, hasTimingsObj: boolean): string | null {
  if (project.status !== "ready" || !hasTimingsObj || !project.stage_timings) {
    return null;
  }
  let heaviestStage: string | null = null;
  let maxSec = 0;
  for (const stage of STAGES_ORDER) {
    const sec = project.stage_timings[stage];
    if (typeof sec === "number" && Number.isFinite(sec) && sec > maxSec) {
      maxSec = sec;
      heaviestStage = stage;
    }
  }
  return heaviestStage;
}

/** Single editorial project row with 7-stage live timing strip, editorial progress bar, stall marker, and actions. */
export function ProjectRow({ project, highlighted = false }: ProjectRowProps) {
  const boundsId = useId();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [editingBounds, setEditingBounds] = useState(false);
  const boundsButtonRef = useRef<HTMLButtonElement | null>(null);
  const [minClipInput, setMinClipInput] = useState(() => String(project.min_clip_sec));
  const [maxClipInput, setMaxClipInput] = useState(() => String(project.max_clip_sec));
  const [boundsError, setBoundsError] = useState<string | null>(null);
  const [boundsNotice, setBoundsNotice] = useState<string | null>(null);
  const [confirmingReanalyze, setConfirmingReanalyze] = useState(false);
  const [reanalyzeFrameMode, setReanalyzeFrameMode] = useState(project.frame_mode ?? "auto");
  const [retryFailedOnly, setRetryFailedOnly] = useState(false);
  const [reanalyzeError, setReanalyzeError] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [openStage, setOpenStage] = useState<string | null>(null);
  const stepsPanelId = `${boundsId}-steps`;

  const retryMutation = useRetryProject();
  const cancelMutation = useCancelProject();
  const deleteMutation = useDeleteProject();
  const boundsMutation = useUpdateClipBounds();
  const reanalyzeMutation = useReanalyzeMoments();
  const frameMutation = useApplyFrameMode();
  const [editingFrame, setEditingFrame] = useState(false);
  const [frameChoice, setFrameChoice] = useState(project.frame_mode ?? "auto");
  const [frameNotice, setFrameNotice] = useState<string | null>(null);
  const [frameError, setFrameError] = useState<string | null>(null);

  const title = resolveProjectTitle(project);
  const statusLabel = PROJECT_STATUS_LABELS[project.status] ?? project.status;
  const rangeOrDuration = formatRangeLabel(project.ranges, project.duration_sec);

  const isJobRunning = project.active_job?.status === "running";
  let activeStage: string | null = null;
  if (
    project.status === "processing" &&
    isJobRunning &&
    project.active_job?.stage &&
    STAGES_ORDER.includes(project.active_job.stage as (typeof STAGES_ORDER)[number]) &&
    project.active_job.stage !== project.last_completed_stage
  ) {
    activeStage = project.active_job.stage;
  } else if (project.status === "awaiting_moments") {
    activeStage = "moments";
  }

  let lastCompletedIndex = -1;
  if (project.status === "ready") {
    lastCompletedIndex = STAGES_ORDER.length - 1;
  } else if (
    project.last_completed_stage &&
    STAGES_ORDER.includes(project.last_completed_stage as (typeof STAGES_ORDER)[number])
  ) {
    lastCompletedIndex = STAGES_ORDER.indexOf(
      project.last_completed_stage as (typeof STAGES_ORDER)[number],
    );
  }

  const isActivelyProcessing =
    project.status === "processing" && isJobRunning && activeStage !== null;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isActivelyProcessing) {
      return;
    }
    setNowMs(Date.now());
    const timerId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timerId);
    };
  }, [isActivelyProcessing]);

  const accSec =
    activeStage && typeof project.stage_timings?.[activeStage] === "number"
      ? project.stage_timings[activeStage]
      : 0;
  const liveElapsed = isActivelyProcessing
    ? (formatElapsedSince(
        project.active_job?.stage_started_at ?? project.active_job?.started_at,
        nowMs,
      ) ?? 0)
    : 0;
  const activeStageSec = accSec + liveElapsed;

  const detail =
    isActivelyProcessing && project.active_job
      ? parseProgressDetail(project.active_job.progress_detail)
      : null;
  const rawProgress = project.active_job?.progress ?? 0;
  const isMeasured =
    isActivelyProcessing &&
    project.active_job !== null &&
    isJobProgressMeasured(project.active_job);
  const rawProgressPct = isMeasured
    ? Math.min(100, Math.max(0, rawProgress * 100))
    : null;
  const progressPct = rawProgressPct !== null ? Math.round(rawProgressPct) : null;
  const tweenedProgressPct = useTweenedNumber(progressPct);

  const prevCompletedIndexRef = useRef<number>(lastCompletedIndex);
  const [justDone, setJustDone] = useState<Set<number>>(() => new Set());
  const justDoneTimersRef = useRef<number[]>([]);

  useEffect(() => {
    const prev = prevCompletedIndexRef.current;
    prevCompletedIndexRef.current = lastCompletedIndex;
    if (lastCompletedIndex > prev) {
      const newlyDone: number[] = [];
      for (let i = prev + 1; i <= lastCompletedIndex; i += 1) {
        newlyDone.push(i);
      }
      setJustDone((curr) => {
        const next = new Set(curr);
        for (const idx of newlyDone) next.add(idx);
        return next;
      });
      const timerId = window.setTimeout(() => {
        setJustDone((curr) => {
          const next = new Set(curr);
          for (const idx of newlyDone) next.delete(idx);
          return next;
        });
      }, 900);
      justDoneTimersRef.current.push(timerId);
    }
  }, [lastCompletedIndex]);

  useEffect(() => {
    return () => {
      for (const id of justDoneTimersRef.current) {
        window.clearTimeout(id);
      }
    };
  }, []);

  const detailText =
    isActivelyProcessing && activeStage
      ? buildProgressDetailText(activeStage, detail, progressPct)
      : null;
  const rawCurrentStep = project.current_step ?? null;
  const currentStep =
    rawCurrentStep && rawCurrentStep.stage === activeStage ? rawCurrentStep : null;
  const lastProgressIso =
    currentStep?.last_update_at ?? project.active_job?.last_progress_at;
  const stallText =
    isActivelyProcessing &&
    project.active_job &&
    activeStage !== null &&
    PROGRESS_REPORTING_STAGES.has(activeStage)
      ? formatStallNotice(
          lastProgressIso,
          project.active_job.stage_started_at ?? project.active_job.started_at,
          nowMs,
          stallThresholdSec(currentStep?.activity ?? null),
        )
      : null;

  let summaryLineText: string | null = null;
  if (isActivelyProcessing && activeStage !== null) {
    const activeStageLabel = STAGE_LABELS[activeStage] ?? activeStage;
    const headPart =
      progressPct !== null ? `${activeStageLabel} ${progressPct}%` : activeStageLabel;
    const etaPart = `sisa tahap ini ${formatEta(currentStep?.eta_sec ?? null)}`;
    const updateElapsed = formatElapsedSince(lastProgressIso, nowMs);
    const summaryParts = [headPart, etaPart];
    if (updateElapsed !== null) {
      summaryParts.push(`update ${formatStepDuration(updateElapsed)} lalu`);
    }
    summaryLineText = summaryParts.join(" · ");
  }

  const hasTimingsObj =
    project.stage_timings !== null && project.stage_timings !== undefined;
  const isLegacyNoTimings =
    !hasTimingsObj &&
    !isActivelyProcessing &&
    (project.status === "ready" || lastCompletedIndex >= 0);
  const heaviestStage = findHeaviestStage(project, hasTimingsObj);

  let totalDurText = "";
  if (isLegacyNoTimings) {
    totalDurText = "—";
  } else if (hasTimingsObj || isActivelyProcessing) {
    let savedTotal = 0;
    if (project.stage_timings) {
      for (const value of Object.values(project.stage_timings)) {
        if (typeof value === "number" && Number.isFinite(value)) {
          savedTotal += value;
        }
      }
    }
    totalDurText = formatStageDuration(
      savedTotal + (isActivelyProcessing ? liveElapsed : 0),
    );
  }

  const handleRetry = async () => {
    setRetryError(null);
    try {
      await retryMutation.mutateAsync(project.id);
    } catch (err) {
      setRetryError(
        err instanceof ApiError
          ? err.message
          : "Gagal mengulang proses project.",
      );
    }
  };

  const handleConfirmDelete = async () => {
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync(project.id);
      setConfirmingDelete(false);
    } catch (err) {
      setDeleteError(
        err instanceof ApiError
          ? err.message
          : "Gagal menghapus project.",
      );
    }
  };

  const isMomentsRunning =
    project.status === "processing" && isJobRunning && activeStage === "moments";
  const hasAnyActiveJob =
    Boolean(project.active_job) ||
    project.status === "processing" ||
    project.status === "queued";
  const isRestoring = project.status === "restoring";
  const isArchived = project.status === "archived" || isRestoring;
  const momentsCompleted =
    !isArchived &&
    (project.last_completed_stage === "moments" ||
    project.last_completed_stage === "prepare" ||
    project.status === "ready");
  const aiNotice = momentsCompleted && !hasAnyActiveJob
    ? describeAiReport((project as { ai_report?: Record<string, unknown> | null }).ai_report)
    : null;
  const proposedCount = project.clip_counts?.proposed ?? 0;
  const readyCount = project.clip_counts?.ready ?? 0;
  const replaceableCount = proposedCount + readyCount;
  const unrenderedClipCount =
    replaceableCount + (project.clip_counts?.approved ?? 0) + (project.clip_counts?.render_failed ?? 0);

  // Minor: closing the editor (Esc or Batal) hands focus back to "Ubah" instead of dropping it on <body>.
  const closeBoundsEditor = () => {
    setEditingBounds(false);
    setBoundsError(null);
    window.setTimeout(() => boundsButtonRef.current?.focus(), 0);
  };

  const handleOpenBoundsEditor = () => {
    setMinClipInput(String(project.min_clip_sec));
    setMaxClipInput(String(project.max_clip_sec));
    setBoundsError(null);
    setBoundsNotice(null);
    setConfirmingReanalyze(false);
    setEditingBounds(true);
  };

  const handleSaveBounds = async () => {
    setBoundsError(null);
    setBoundsNotice(null);
    const parsedMin = Number(minClipInput.trim());
    const parsedMax = Number(maxClipInput.trim());
    if (!Number.isInteger(parsedMin) || parsedMin < 1) {
      setBoundsError("Minimal durasi klip harus bilangan bulat minimal 1 detik.");
      return;
    }
    if (!Number.isInteger(parsedMax) || parsedMax < 1) {
      setBoundsError("Maksimal durasi klip harus bilangan bulat minimal 1 detik.");
      return;
    }
    if (parsedMax < parsedMin) {
      setBoundsError("Durasi maksimal klip tidak boleh lebih kecil dari durasi minimal.");
      return;
    }
    try {
      await boundsMutation.mutateAsync({
        projectId: project.id,
        min_clip_sec: parsedMin,
        max_clip_sec: parsedMax,
      });
      setEditingBounds(false);
      setBoundsNotice(
        momentsCompleted
          ? "Batas durasi klip tersimpan."
          : "Batas durasi klip diperbarui untuk tahap Momen.",
      );
    } catch (err) {
      setBoundsError(
        err instanceof ApiError
          ? err.message
          : "Gagal menyimpan batas durasi klip.",
      );
    }
  };

  const handleApplyFrameMode = async () => {
    setFrameError(null);
    try {
      const result = await frameMutation.mutateAsync({ projectId: project.id, frameMode: frameChoice });
      setEditingFrame(false);
      const skipped =
        result.skipped > 0 ? ` ${result.skipped} klip tanpa wajah terdeteksi tidak diubah.` : "";
      setFrameNotice(`Tata letak ${result.updated} klip diganti.${skipped}`);
    } catch (err) {
      setFrameError(err instanceof ApiError ? err.message : "Gagal mengganti bingkai klip.");
    }
  };

  const handleConfirmReanalyze = async () => {
    setReanalyzeError(null);
    try {
      await reanalyzeMutation.mutateAsync({ projectId: project.id, frameMode: reanalyzeFrameMode });
      setConfirmingReanalyze(false);
      setBoundsNotice(null);
    } catch (err) {
      setReanalyzeError(
        err instanceof ApiError
          ? err.message
          : "Gagal menjadwalkan pencarian momen ulang.",
      );
    }
  };

  const handleBoundsInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!isMomentsRunning && !boundsMutation.isPending) {
        void handleSaveBounds();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeBoundsEditor();
    }
  };

  const handleConfirmCancel = async () => {
    setCancelError(null);
    try {
      await cancelMutation.mutateAsync(project.id);
      setConfirmingCancel(false);
    } catch (err) {
      setConfirmingCancel(false);
      setCancelError(err instanceof ApiError ? err.message : "Gagal membatalkan project.");
    }
  };

  const canCancel = project.status === "queued" || project.status === "processing";
  const isCancelRequested = Boolean(project.active_job?.cancel_requested_at);
  const cancelStageName = activeStage ? (STAGE_LABELS[activeStage] ?? activeStage) : "berjalan";

  return (
    <article
      id={`project-${project.id}`}
      className={`proj-row${highlighted ? " is-search-highlighted" : ""}`}
      data-highlighted={highlighted ? "true" : undefined}
    >
      <div className="proj-meta-col">
        <div className="caps">{statusLabel}</div>
        {project.ranges && project.ranges.length > 0 ? (
          <div className="tabular proj-meta-range">
            {project.ranges.map(([start, end], index) => (
              <span key={index} className="proj-meta-range-item">
                {`${formatTimecode(start ?? 0)}–${formatTimecode(end ?? 0)}`}
              </span>
            ))}
          </div>
        ) : (
          <div className="tabular proj-meta-range">{rangeOrDuration}</div>
        )}
      </div>

      <div>
        <h3 className="proj-title">{title}</h3>

        <div className="byline caps">
          <span>{project.content_type}</span>
          <span>{getSourceLabel(project)}</span>
          {typeof project.source_resolution_class === "number" && project.source_resolution_class > 0 ? (
            <span>{`Sumber ${project.source_resolution_class}p`}</span>
          ) : null}
          <span>{getMomentSourceLabel(project.moment_source)}</span>
        </div>

        <div className="proj-bounds-row">
          <span>{`Bingkai klip: ${formatFrameMode(project.frame_mode)}`}</span>
          {!isArchived && unrenderedClipCount > 0 ? (
            <button
              type="button"
              className="link-act"
              aria-expanded={editingFrame}
              disabled={isMomentsRunning || frameMutation.isPending}
              onClick={() => {
                setFrameChoice(project.frame_mode ?? "auto");
                setFrameError(null);
                setFrameNotice(null);
                setEditingFrame(true);
              }}
            >
              Ganti bingkai
            </button>
          ) : null}
        </div>

        {editingFrame ? (
          <div className="proj-bounds-editor">
            <div className="proj-bounds-fields">
              <div className="proj-bounds-field" style={{ minWidth: 220 }}>
                <label className="caps" htmlFor={`frame-mode-${project.id}`}>
                  Bingkai baru
                </label>
                <EditorialDropdown
                  id={`frame-mode-${project.id}`}
                  ariaLabel="Bingkai baru"
                  value={frameChoice}
                  options={FRAME_MODE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
                  onChange={setFrameChoice}
                />
              </div>
            </div>
            <p className="key-footnote">
              {`Berlaku langsung untuk ${unrenderedClipCount} klip yang belum dirender, tanpa cari momen ulang. Fokus wajah memakai wajah yang sudah terdeteksi; Otomatis mengembalikan tata letak hasil reframe.`}
            </p>
            <div className="proj-bounds-actions">
              <button
                type="button"
                className="link-act"
                disabled={frameMutation.isPending}
                onClick={() => void handleApplyFrameMode()}
              >
                {frameMutation.isPending ? "Menerapkan..." : "Terapkan ke klip"}
              </button>
              <button
                type="button"
                className="link-act is-sub"
                disabled={frameMutation.isPending}
                onClick={() => setEditingFrame(false)}
              >
                Batal
              </button>
            </div>
            {frameError ? (
              <p className="key-footnote" role="alert">
                {frameError}
              </p>
            ) : null}
          </div>
        ) : null}

        {frameNotice ? (
          <p className="key-footnote" role="status">
            {frameNotice}
          </p>
        ) : null}

        <div className="proj-bounds-row">
          <span className="tabular">{`Durasi klip: ${project.min_clip_sec}–${project.max_clip_sec} dtk`}</span>
          {!isArchived ? (
            <button
              type="button"
              className="link-act"
              ref={boundsButtonRef}
              aria-expanded={editingBounds}
              disabled={isMomentsRunning || boundsMutation.isPending || reanalyzeMutation.isPending}
              onClick={handleOpenBoundsEditor}
            >
              Ubah
            </button>
          ) : null}
        </div>

        {isArchived ? (
          <ArchivedNotice project={project} isRestoring={isRestoring} />
        ) : null}

        {editingBounds ? (
          <div className="proj-bounds-editor">
            <div className="proj-bounds-fields">
              <div className="proj-bounds-field">
                <label className="caps" htmlFor={`${boundsId}-min-clip`}>
                  Minimal (dtk)
                </label>
                <input
                  id={`${boundsId}-min-clip`}
                  type="number"
                  min={1}
                  step={1}
                  className="editorial-input tabular"
                  value={minClipInput}
                  onChange={(e) => setMinClipInput(e.target.value)}
                  onKeyDown={handleBoundsInputKeyDown}
                />
              </div>
              <div className="proj-bounds-field">
                <label className="caps" htmlFor={`${boundsId}-max-clip`}>
                  Maksimal (dtk)
                </label>
                <input
                  id={`${boundsId}-max-clip`}
                  type="number"
                  min={1}
                  step={1}
                  className="editorial-input tabular"
                  value={maxClipInput}
                  onChange={(e) => setMaxClipInput(e.target.value)}
                  onKeyDown={handleBoundsInputKeyDown}
                />
              </div>
            </div>
            {boundsError ? (
              <p className="key-footnote" role="alert">
                {boundsError}
              </p>
            ) : null}
            <div className="proj-bounds-actions">
              <button
                type="button"
                className="link-act"
                disabled={isMomentsRunning || boundsMutation.isPending}
                onClick={() => void handleSaveBounds()}
              >
                {boundsMutation.isPending ? "Menyimpan..." : "Simpan batas"}
              </button>
              <button
                type="button"
                className="link-act is-sub"
                disabled={boundsMutation.isPending}
                onClick={closeBoundsEditor}
              >
                Batal
              </button>
            </div>
          </div>
        ) : boundsNotice ? (
          <p className="key-footnote" role="status">
            {boundsNotice}
          </p>
        ) : null}

        <p className="section-deck">
          {formatClipCountsSentence(project.clip_counts, {
            status: project.status,
            activeStage,
            sourceType: project.source_type,
          })}
        </p>

        {isActivelyProcessing && project.active_job && activeStage ? (
          <div className="proj-progress">
            <EditorialProgressBar
              progressPct={rawProgressPct}
              label={`Progres tahap ${STAGE_LABELS[activeStage]}`}
              detailText={detailText}
              durationText={formatStageDuration(activeStageSec)}
              stallText={stallText}
            />
          </div>
        ) : null}

        <div className="stage-trail" aria-label="Tahapan proses">
          {STAGES_ORDER.map((stage, index) => {
            const isActive = stage === activeStage;
            const isDone = index <= lastCompletedIndex;
            const isHeaviest = stage === heaviestStage;
            const isInterruptedStage =
              (project.status === "failed" || project.status === "cancelled") &&
              index === lastCompletedIndex + 1;
            const stageSaved = project.stage_timings?.[stage];
            const isUnstarted =
              !isActive &&
              !isDone &&
              !isInterruptedStage &&
              !(hasTimingsObj && typeof stageSaved === "number");
            const isOpen = openStage === stage;

            const label =
              stage === "moments" &&
              project.moment_source === "claude_manual" &&
              (isActive || project.status === "awaiting_moments")
                ? "Momen salin-tempel"
                : STAGE_LABELS[stage];

            let className = "stage-item";
            if (isActive) {
              className = "stage-item stage-now";
            } else if (isHeaviest) {
              className = "stage-item is-done is-heaviest";
            } else if (isDone) {
              className = "stage-item is-done";
            }
            if (isOpen) {
              className += " is-open";
            }
            if (justDone.has(index)) {
              className += " is-just-done";
            }

            let stageDurText = "";
            if (isActive) {
              if (tweenedProgressPct !== null) {
                stageDurText = `${tweenedProgressPct}% · ${formatStageDuration(activeStageSec)}`;
              } else if (project.status === "processing") {
                stageDurText = formatStageDuration(activeStageSec);
              }
            } else if (hasTimingsObj && typeof stageSaved === "number") {
              stageDurText = formatStageDuration(stageSaved);
            } else if (isLegacyNoTimings && (isDone || project.status === "ready")) {
              stageDurText = "—";
            }

            return (
              <button
                key={stage}
                type="button"
                className={className}
                disabled={isUnstarted}
                aria-expanded={isOpen}
                aria-controls={stepsPanelId}
                onClick={() => setOpenStage((prev) => (prev === stage ? null : stage))}
              >
                <span className="stage-name">{label}</span>
                {isHeaviest ? <span className="sr-only"> (tahap terlama)</span> : null}
                <span className="stage-dur tabular">
                  {isActive && tweenedProgressPct !== null ? (
                    <>
                      <span aria-hidden="true">{`${tweenedProgressPct}%`}</span>
                      {` · ${formatStageDuration(activeStageSec)}`}
                    </>
                  ) : (
                    stageDurText
                  )}
                </span>
              </button>
            );
          })}

          <div className="stage-total">
            <span className="stage-name">Total</span>
            <span className="stage-dur tabular">{totalDurText}</span>
          </div>
        </div>

        {summaryLineText ? (
          <p className="stage-summary-line">{summaryLineText}</p>
        ) : null}

        <div id={stepsPanelId} className="stage-steps-wrap" hidden={openStage === null}>
          {openStage !== null ? (
            <StageStepsPanel
              projectId={project.id}
              stage={openStage}
              live={isActivelyProcessing && openStage === activeStage}
              activeStage={activeStage}
              projectStatus={project.status}
            />
          ) : null}
        </div>

        {aiNotice ? (
          <div style={{ marginTop: 12 }}>
            <StatusNotice
              role={aiNotice.role}
              title={aiNotice.title}
              message={aiNotice.message}
              action={
                <button
                  type="button"
                  className="link-act"
                  disabled={editingBounds || reanalyzeMutation.isPending || boundsMutation.isPending}
                  onClick={() => {
                    setRetryFailedOnly(aiNotice.retryFailedOnly);
                    setReanalyzeFrameMode(project.frame_mode ?? "auto");
                    setConfirmingReanalyze(true);
                    setReanalyzeError(null);
                  }}
                >
                  {aiNotice.actionLabel}
                </button>
              }
            />
          </div>
        ) : null}

        {project.status === "failed" && project.last_error ? (
          <div style={{ marginTop: 12 }}>
            <StatusNotice
              role="alert"
              title="PROSES GAGAL"
              message={`[${project.last_error.code}] ${project.last_error.message}`}
              action={
                <button
                  type="button"
                  className="link-act"
                  onClick={() => void handleRetry()}
                  disabled={retryMutation.isPending}
                >
                  Ulangi proses
                </button>
              }
            />
            {retryError ? (
              <p className="section-deck" role="alert">
                {retryError}
              </p>
            ) : null}
          </div>
        ) : null}

        {canCancel && isCancelRequested ? (
          <p className="section-deck" role="status">
            {`Membatalkan... menunggu tahap ${cancelStageName} selesai`}
          </p>
        ) : null}

        {project.status === "cancelled" && retryError ? (
          <p className="section-deck" role="alert">
            {retryError}
          </p>
        ) : null}

        {cancelError ? (
          <p className="section-deck" role="alert">
            {cancelError}
          </p>
        ) : null}

        <div className="proj-actions">
          {project.status === "cancelled" ? (
            <button
              type="button"
              className="link-act"
              onClick={() => void handleRetry()}
              disabled={retryMutation.isPending}
            >
              Lanjutkan
            </button>
          ) : null}

          {canCancel ? (
            <button
              type="button"
              className="link-act is-sub"
              disabled={isCancelRequested || cancelMutation.isPending}
              onClick={() => {
                setConfirmingCancel(true);
                setCancelError(null);
              }}
            >
              Batal
            </button>
          ) : null}

          {momentsCompleted ? (
            <button
              type="button"
              className="link-act"
              disabled={hasAnyActiveJob || editingBounds || reanalyzeMutation.isPending || boundsMutation.isPending}
              onClick={() => {
                setRetryFailedOnly(false);
                setReanalyzeFrameMode(project.frame_mode ?? "auto");
                setConfirmingReanalyze(true);
                setReanalyzeError(null);
              }}
            >
              Cari momen ulang dengan batas ini
            </button>
          ) : null}

          {!confirmingDelete ? (
            <button
              type="button"
              className="link-act is-sub"
              onClick={() => {
                setConfirmingDelete(true);
                setDeleteError(null);
              }}
            >
              Hapus
            </button>
          ) : (
            <>
              <span className="section-deck" style={{ marginTop: 0 }}>
                Konfirmasi hapus project ini?
              </span>
              <button
                type="button"
                className="link-act"
                onClick={() => void handleConfirmDelete()}
                disabled={deleteMutation.isPending}
              >
                Ya, hapus
              </button>
              <button
                type="button"
                className="link-act is-sub"
                onClick={() => {
                  setConfirmingDelete(false);
                  setDeleteError(null);
                }}
              >
                Batal
              </button>
            </>
          )}
        </div>

        {confirmingReanalyze ? (
          <div style={{ marginTop: 12 }}>
            <div className="form-field" style={{ marginBottom: 12, maxWidth: 260 }}>
              <label htmlFor={`reanalyze-frame-${project.id}`} className="caps">
                Bingkai klip usulan
              </label>
              <EditorialDropdown
                id={`reanalyze-frame-${project.id}`}
                ariaLabel="Bingkai klip usulan"
                value={reanalyzeFrameMode}
                options={FRAME_MODE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
                onChange={setReanalyzeFrameMode}
              />
            </div>
            <ConfirmBar
              title="KONFIRMASI CARI MOMEN ULANG"
              ariaLabel="Konfirmasi cari momen ulang"
              message={`${retryFailedOnly ? "Bagian yang sudah berhasil dipakai ulang dari simpanan; hanya bagian yang gagal ditanyakan ulang ke AI, lalu momen dipilih ulang. " : ""}Akan mengganti ${replaceableCount} klip (${proposedCount} usulan baru, ${readyCount} siap render${readyCount > 0 ? " — beserta pilihan hook dan urutannya" : ""}) dengan pencarian momen baru berdurasi ${project.min_clip_sec}–${project.max_clip_sec} dtk.${readyCount > 0 ? ` Perhatian: ${readyCount} klip siap render akan dihapus dan dibuat ulang sebagai usulan baru.` : ""} Klip yang sudah masuk antrean render, sedang dirender, selesai render, gagal render, atau ditolak tidak akan disentuh.`}
              confirmLabel="Ya, cari momen ulang"
              cancelLabel="Batal"
              pending={reanalyzeMutation.isPending}
              onConfirm={() => void handleConfirmReanalyze()}
              onCancel={() => {
                setConfirmingReanalyze(false);
                setReanalyzeError(null);
              }}
            />
          </div>
        ) : null}

        {reanalyzeError ? (
          <div style={{ marginTop: 12 }}>
            <StatusNotice role="alert" title="GAGAL MENCARI MOMEN ULANG" message={reanalyzeError} />
          </div>
        ) : null}

        {deleteError ? (
          <div style={{ marginTop: 12 }}>
            <StatusNotice role="alert" title="GAGAL MENGHAPUS" message={deleteError} />
          </div>
        ) : null}

        {project.moment_source === "claude_manual" ? (
          <ClaudeManualPanel project={project} />
        ) : null}

        <ConfirmDialog
          open={confirmingCancel}
          title="Batalkan pemrosesan?"
          body="Unduhan dan tahap yang sedang berjalan dihentikan. Project tetap tersimpan dan bisa dilanjutkan dari tahap terakhir yang selesai."
          confirmLabel="Ya, batalkan"
          cancelLabel="Kembali"
          pending={cancelMutation.isPending}
          onConfirm={() => void handleConfirmCancel()}
          onClose={() => setConfirmingCancel(false)}
        />
      </div>
    </article>
  );
}

const RESTORE_STAGE_LABELS: Record<string, string> = {
  ingest: "Unduh video",
  audio: "Audio",
  proxy: "Proxy",
};

/** Archived project: source gone, link to the original video, and restore (or its progress with Batal). */
function ArchivedNotice({ project, isRestoring }: { project: ProjectSummary; isRestoring: boolean }) {
  const cancelRestore = useCancelRestore();
  const [error, setError] = useState<string | null>(null);
  const job = project.active_job;
  const stage = job?.stage ? (RESTORE_STAGE_LABELS[job.stage] ?? job.stage) : null;
  const pct = job ? Math.round((job.progress ?? 0) * 100) : 0;
  const cancelling = Boolean(job?.cancel_requested_at);
  return (
    <div className="proj-archived">
      {isRestoring ? (
        <p className="key-footnote" role="status">
          {job?.status === "running" && stage
            ? `Memulihkan video: ${stage} ${pct}%`
            : "Pemulihan video menunggu antrean."}
          {cancelling ? " Membatalkan..." : ""}
        </p>
      ) : (
        <p className="key-footnote">Video sumber sudah dihapus untuk menghemat ruang.</p>
      )}
      <div className="proj-archived-actions">
        {project.youtube_url ? (
          <a href={project.youtube_url} target="_blank" rel="noreferrer" className="link-act">
            Buka video asli
          </a>
        ) : (
          <span className="key-footnote">
            {`${project.original_filename ?? "File asli"}: file unggahan, unggah ulang lewat project baru.`}
          </span>
        )}
        {!isRestoring && project.youtube_url ? <RestoreButton projectId={project.id} /> : null}
        {isRestoring ? (
          <button
            type="button"
            className="link-act is-sub"
            disabled={cancelling || cancelRestore.isPending}
            onClick={() => {
              setError(null);
              cancelRestore.mutate(project.id, {
                onError: (err) => setError(err instanceof Error ? err.message : "Gagal membatalkan pemulihan."),
              });
            }}
          >
            Batal
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="key-footnote" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
