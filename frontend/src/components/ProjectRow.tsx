import { Fragment, useState } from "react";
import { ApiError } from "../api/client";
import {
  useDeleteProject,
  useRetryProject,
  type ProjectSummary,
} from "../api/projects";
import {
  PROJECT_STATUS_LABELS,
  STAGES_ORDER,
  STAGE_LABELS,
  formatClipCountsSentence,
  formatRangeLabel,
} from "../lib/format";
import { ClaudeManualPanel } from "./ClaudeManualPanel";
import { StatusNotice } from "./StatusNotice";

export interface ProjectRowProps {
  project: ProjectSummary;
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

/** Single editorial project row with 7-stage progress trail, retry/delete actions, and conditional ClaudeManualPanel. */
export function ProjectRow({ project }: ProjectRowProps) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  const retryMutation = useRetryProject();
  const deleteMutation = useDeleteProject();

  const title =
    project.title ||
    project.original_filename ||
    project.youtube_url ||
    "Project tanpa judul";
  const statusLabel = PROJECT_STATUS_LABELS[project.status] ?? project.status;
  const rangeOrDuration = formatRangeLabel(project.ranges, project.duration_sec);

  let activeStage: string | null = null;
  if (
    project.status === "processing" &&
    project.active_job?.stage &&
    STAGES_ORDER.includes(project.active_job.stage as (typeof STAGES_ORDER)[number])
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

  const progressPct =
    project.status === "processing" &&
    project.active_job &&
    project.active_job.progress > 0
      ? Math.round(project.active_job.progress * 100)
      : null;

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

  return (
    <article className="proj-row">
      <div className="proj-meta-col">
        <div className="caps">{statusLabel}</div>
        <div className="tabular">{rangeOrDuration}</div>
      </div>

      <div>
        <h3 className="proj-title">{title}</h3>

        <div className="byline caps">
          <span>{project.content_type}</span>
          <span>{getSourceLabel(project)}</span>
          <span>{getMomentSourceLabel(project.moment_source)}</span>
        </div>

        <p className="section-deck">{formatClipCountsSentence(project.clip_counts)}</p>

        <div className="stage-trail" aria-label="Tahapan proses">
          {STAGES_ORDER.map((stage, index) => {
            const isActive = stage === activeStage;
            const isDone = index <= lastCompletedIndex;
            const label =
              stage === "moments" &&
              project.moment_source === "claude_manual" &&
              (isActive || project.status === "awaiting_moments")
                ? "Momen salin-tempel"
                : STAGE_LABELS[stage];

            return (
              <Fragment key={stage}>
                {index > 0 ? <span aria-hidden="true">·</span> : null}
                {isActive ? (
                  <span className="stage-now">
                    {label}
                    {progressPct !== null ? (
                      <>
                        {" "}
                        <span className="tabular">{progressPct}%</span>
                      </>
                    ) : null}
                  </span>
                ) : (
                  <span className={isDone ? "stage-item is-done" : "stage-item"}>
                    {label}
                  </span>
                )}
              </Fragment>
            );
          })}
        </div>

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

        <div className="proj-actions">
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

        {deleteError ? (
          <div style={{ marginTop: 12 }}>
            <StatusNotice role="alert" title="GAGAL MENGHAPUS" message={deleteError} />
          </div>
        ) : null}

        {project.moment_source === "claude_manual" ? (
          <ClaudeManualPanel project={project} />
        ) : null}
      </div>
    </article>
  );
}
