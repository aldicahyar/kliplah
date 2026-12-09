import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useProjectSteps, type JobStep } from "../api/projects";
import { LoadingRule } from "./LoadingRule";
import { STAGE_LABELS, formatClipDuration } from "../lib/format";
import {
  ACTIVITY_LABELS,
  STEP_STATUS_ICON,
  STEP_STATUS_LABELS,
  formatStepDuration,
  getStepDurationSec,
  summarizeDoneParts,
} from "../lib/steps";

export interface StageStepsPanelProps {
  projectId: string;
  stage: string;
  live: boolean;
  activeStage?: string | null;
  projectStatus?: string;
}

const CHECKLIST_BY_KEY: Record<string, readonly string[]> = {
  "moments.window": ["reading", "writing", "checking"],
  "moments.window_half": ["reading", "writing", "checking"],
  "prepare.clip": ["reframe", "layout", "thumbnail"],
};

interface CandidateItem {
  key: string;
  start: number;
  end: number;
  hook: string;
  chosen: boolean;
  clipId: string | null;
  partLabel: string | null;
}

function resolveCandidatePartLabel(step: JobStep): string | null {
  if (step.key === "moments.window_half") {
    const match = /Bagian\s+(\d+)/i.exec(step.label);
    return match ? `bagian ${match[1]}` : step.label.toLowerCase();
  }
  if (typeof step.part === "number") {
    return `bagian ${step.part}`;
  }
  return null;
}

function collectCandidates(steps: JobStep[]): CandidateItem[] {
  const items: CandidateItem[] = [];
  for (const step of steps) {
    if (step.status === "retried") {
      continue;
    }
    const rawCands =
      step.detail && typeof step.detail === "object" ? step.detail.candidates : null;
    if (!Array.isArray(rawCands)) {
      continue;
    }
    const partLabel = resolveCandidatePartLabel(step);
    rawCands.forEach((raw, idx) => {
      if (!raw || typeof raw !== "object") {
        return;
      }
      const cand = raw as Record<string, unknown>;
      const start =
        typeof cand.start === "number" && Number.isFinite(cand.start) ? cand.start : 0;
      const end =
        typeof cand.end === "number" && Number.isFinite(cand.end) ? cand.end : 0;
      const hook = typeof cand.hook === "string" ? cand.hook.trim() : "";
      const chosen = cand.chosen === true;
      const clipId =
        typeof cand.clip_id === "string" && cand.clip_id.length > 0 ? cand.clip_id : null;
      items.push({
        key: `${step.id}-${idx}`,
        start,
        end,
        hook,
        chosen,
        clipId,
        partLabel,
      });
    });
  }
  return items;
}

function formatActivityText(
  activity: string,
  detail: Record<string, unknown> | null | undefined,
  isRunning: boolean,
): string {
  const base = ACTIVITY_LABELS[activity] ?? activity;
  if (activity !== "writing" || !isRunning || !detail || typeof detail !== "object") {
    return base;
  }
  const parts = [base];
  const tokens = detail.tokens;
  if (typeof tokens === "number" && Number.isFinite(tokens)) {
    parts.push(`${tokens} token`);
  }
  const tokPerSec = detail.tok_per_sec;
  if (typeof tokPerSec === "number" && Number.isFinite(tokPerSec)) {
    parts.push(`${tokPerSec.toFixed(1).replace(".", ",")} token/dtk`);
  }
  return parts.join(" · ");
}

function StepItemRow({ step }: { step: JobStep }) {
  const icon = STEP_STATUS_ICON[step.status] ?? "·";
  const durSec = getStepDurationSec(step);
  const detail = step.detail && typeof step.detail === "object" ? step.detail : null;
  const errorText =
    detail && typeof detail.error === "string" && detail.error.trim().length > 0
      ? detail.error.trim()
      : null;
  const candCount =
    detail && Array.isArray(detail.candidates) ? detail.candidates.length : 0;
  const statusTag =
    step.status !== "done" && step.status !== "running"
      ? STEP_STATUS_LABELS[step.status] ?? step.status
      : null;

  const metaParts: string[] = [];
  if (statusTag) {
    metaParts.push(statusTag);
  }
  if (candCount > 0 && step.status !== "retried") {
    metaParts.push(`${candCount} kandidat`);
  }
  if (durSec !== null) {
    metaParts.push(formatStepDuration(durSec));
  }

  return (
    <li className={`stage-part-row is-${step.status}`}>
      <span className="stage-step-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="stage-part-label">{step.label}</span>
      {metaParts.length > 0 ? (
        <span className="stage-part-meta tabular">{metaParts.join(" · ")}</span>
      ) : null}
      {errorText ? <div className="stage-part-error">{errorText}</div> : null}
    </li>
  );
}

/** Expandable step log panel for a single pipeline stage (`GET /api/projects/{id}/steps`). */
export function StageStepsPanel({
  projectId,
  stage,
  live,
  activeStage,
  projectStatus,
}: StageStepsPanelProps) {
  const partsListId = useId();
  const [showParts, setShowParts] = useState(false);
  const stepsQuery = useProjectSteps(projectId, stage, { live });
  const { refetch } = stepsQuery;
  const prevRef = useRef({ projectId, stage, live, activeStage, projectStatus });

  useEffect(() => {
    setShowParts(false);
  }, [projectId, stage]);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { projectId, stage, live, activeStage, projectStatus };
    if (prev.projectId !== projectId || prev.stage !== stage) {
      return;
    }
    if (
      (prev.live && !live) ||
      prev.activeStage !== activeStage ||
      prev.projectStatus !== projectStatus
    ) {
      void refetch();
    }
  }, [projectId, stage, live, activeStage, projectStatus, refetch]);

  const stageLabel = STAGE_LABELS[stage] ?? stage;
  const stageData = stepsQuery.data?.stages?.[stage];
  const steps = stageData?.steps ?? [];

  if (stepsQuery.isLoading && !stepsQuery.data) {
    return (
      <section className="stage-steps-panel" aria-label={`Detail tahap ${stageLabel}`}>
        <div className="stage-steps-head">
          <span className="stage-steps-title">{`▾ ${stageLabel}`}</span>
        </div>
        <LoadingRule label="Memuat langkah proses" />
      </section>
    );
  }

  if (stepsQuery.isError) {
    const errMsg =
      stepsQuery.error instanceof Error
        ? stepsQuery.error.message
        : "Gagal memuat catatan langkah.";
    return (
      <section className="stage-steps-panel" aria-label={`Detail tahap ${stageLabel}`}>
        <div className="stage-steps-head">
          <span className="stage-steps-title">{`▾ ${stageLabel}`}</span>
          <button
            type="button"
            className="link-act"
            onClick={() => void stepsQuery.refetch()}
          >
            Muat ulang
          </button>
        </div>
        <p className="key-footnote" role="alert">
          {errMsg}
        </p>
      </section>
    );
  }

  if (steps.length === 0) {
    return (
      <section className="stage-steps-panel" aria-label={`Detail tahap ${stageLabel}`}>
        <div className="stage-steps-head">
          <span className="stage-steps-title">{`▾ ${stageLabel}`}</span>
        </div>
        <p className="key-footnote">Belum ada catatan langkah untuk tahap ini.</p>
      </section>
    );
  }

  const runningSteps = steps.filter((s) => s.status === "running");
  const activeStep = runningSteps.length > 0 ? runningSteps[runningSteps.length - 1] : null;
  const hasRunningStep = activeStep !== null;

  const partGroupSteps =
    stage === "moments"
      ? steps.filter((s) => s.key === "moments.window" || s.key === "moments.window_half")
      : stage === "prepare"
        ? steps.filter((s) => s.key === "prepare.clip")
        : steps.filter((s) => s.part != null);

  const nonRunningPartSteps = partGroupSteps.filter((s) => s.status !== "running");
  const doneSummary = summarizeDoneParts(partGroupSteps);

  const otherSteps =
    stage === "moments"
      ? steps.filter(
          (s) =>
            s.key !== "moments.window" &&
            s.key !== "moments.window_half" &&
            s.status !== "running",
        )
      : stage === "prepare"
        ? steps.filter((s) => s.key !== "prepare.clip" && s.status !== "running")
        : steps.filter((s) => s.part == null && s.status !== "running");

  const visibleFailedParts =
    doneSummary && !showParts
      ? nonRunningPartSteps.filter(
          (s) => s.status === "failed" || s.status === "interrupted",
        )
      : [];

  const candidates = stage === "moments" ? collectCandidates(steps) : [];
  const momentsCompleted = steps.some(
    (s) => (s.key === "moments.select" || s.key === "moments.import") && s.status === "done",
  );
  const candidatesProvisional =
    live ||
    hasRunningStep ||
    (!momentsCompleted &&
      steps.some(
        (s) =>
          s.status === "failed" ||
          s.status === "interrupted" ||
          s.status === "cancelled" ||
          s.status === "skipped",
      ));
  const checklist = activeStep ? CHECKLIST_BY_KEY[activeStep.key] ?? null : null;

  return (
    <section className="stage-steps-panel" aria-label={`Detail tahap ${stageLabel}`}>
      <div className="stage-steps-head">
        <span className="stage-steps-title">{`▾ ${stageLabel}`}</span>
      </div>

      {activeStep ? (
        <div className="stage-active-step">
          <div className="stage-active-label">{activeStep.label}</div>
          {checklist ? (
            <ul className="stage-activity-list">
              {checklist.map((act, idx) => {
                const activeIdx = activeStep.activity
                  ? checklist.indexOf(activeStep.activity)
                  : -1;
                let state: "done" | "running" | "pending" = "pending";
                if (activeIdx >= 0) {
                  if (idx < activeIdx) {
                    state = "done";
                  } else if (idx === activeIdx) {
                    state = "running";
                  }
                }
                const icon = STEP_STATUS_ICON[state];
                const text = formatActivityText(act, activeStep.detail, state === "running");

                return (
                  <li key={act} className={`stage-activity-item is-${state}`}>
                    <span className="stage-step-icon" aria-hidden="true">
                      {icon}
                    </span>
                    <span>{text}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <ul className="stage-activity-list">
              <li className="stage-activity-item is-running">
                <span className="stage-step-icon" aria-hidden="true">
                  {STEP_STATUS_ICON.running}
                </span>
                <span>
                  {activeStep.activity && activeStep.activity in ACTIVITY_LABELS
                    ? formatActivityText(activeStep.activity, activeStep.detail, true)
                    : "Sedang berjalan"}
                </span>
              </li>
            </ul>
          )}
        </div>
      ) : null}

      {doneSummary ? (
        <div className="stage-done-block">
          <div className="stage-done-summary">
            <span>{doneSummary}</span>
            {nonRunningPartSteps.length > 0 ? (
              <button
                type="button"
                className="link-act"
                aria-expanded={showParts}
                aria-controls={partsListId}
                onClick={() => setShowParts((prev) => !prev)}
              >
                {showParts ? "Sembunyikan per bagian" : "Lihat per bagian"}
              </button>
            ) : null}
          </div>
          {showParts ? (
            <ul id={partsListId} className="stage-parts-list">
              {nonRunningPartSteps.map((step) => (
                <StepItemRow key={step.id} step={step} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : nonRunningPartSteps.length > 0 ? (
        <ul className="stage-parts-list">
          {nonRunningPartSteps.map((step) => (
            <StepItemRow key={step.id} step={step} />
          ))}
        </ul>
      ) : null}

      {visibleFailedParts.length > 0 ? (
        <ul className="stage-parts-list">
          {visibleFailedParts.map((step) => (
            <StepItemRow key={step.id} step={step} />
          ))}
        </ul>
      ) : null}

      {otherSteps.length > 0 ? (
        <ul className="stage-parts-list">
          {otherSteps.map((step) => (
            <StepItemRow key={step.id} step={step} />
          ))}
        </ul>
      ) : null}

      {stage === "moments" && candidates.length > 0 ? (
        <div className="stage-candidates">
          <div className="stage-candidates-head">
            {candidatesProvisional
              ? "Momen ditemukan (sementara):"
              : "Momen ditemukan:"}
          </div>
          <ul className="stage-candidates-list">
            {candidates.map((cand) => (
              <li key={cand.key} className="stage-candidate-row">
                <span className="stage-cand-time tabular">
                  {`${formatClipDuration(cand.start)}–${formatClipDuration(cand.end)}`}
                </span>
                <span className="stage-cand-hook">
                  {cand.hook || "Momen tanpa judul"}
                </span>
                {cand.partLabel ? (
                  <span className="stage-cand-part">{cand.partLabel}</span>
                ) : null}
                {cand.chosen && cand.clipId ? (
                  <Link
                    to={`/tinjau?highlight=${encodeURIComponent(cand.clipId)}`}
                    className="link-act stage-cand-link"
                  >
                    jadi klip
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
