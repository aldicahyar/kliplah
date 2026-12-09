import type { ActivityActive, ActivityOut } from "../api/activity";
import { STAGE_LABELS } from "./format";

export const BASE_TITLE = "Kliplah — Meja Redaksi Klip Lokal";
export const TITLE_SUFFIX = " - Kliplah";

export type ActivityActiveItem = ActivityActive;

export interface ProgressDetail {
  phase?: string;
  downloaded_bytes?: number;
  total_bytes?: number | null;
  speed_bps?: number | null;
  eta_sec?: number | null;
  part?: number;
  total_parts?: number;
  failed_parts?: number;
}

export function parseProgressDetail(
  raw: Record<string, unknown> | null | undefined,
): ProgressDetail | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  return raw as ProgressDetail;
}

export function isJobProgressMeasured(
  job: { progress: number; progress_detail: unknown } | null | undefined,
): boolean {
  if (!job) {
    return false;
  }
  const detail = parseProgressDetail(
    job.progress_detail as Record<string, unknown> | null | undefined,
  );
  const rawProgress = job.progress ?? 0;
  const hasKnownDownloadTotal =
    typeof detail?.total_bytes === "number" && detail.total_bytes > 0;
  return (
    rawProgress > 0 ||
    ((detail?.phase === "downloading" || detail?.phase === "range") &&
      hasKnownDownloadTotal) ||
    detail?.phase === "merging" ||
    (typeof detail?.part === "number" &&
      typeof detail?.total_parts === "number" &&
      detail.total_parts > 0 &&
      detail?.phase !== "range")
  );
}

export type FinishedNotice = {
  id: string;
  title: string | null;
  status: "ready" | "failed" | "awaiting_moments";
};

export const NOTICE_TEXT: Record<
  FinishedNotice["status"],
  { tab: string; notify: string }
> = {
  ready: { tab: "Selesai", notify: "Selesai diproses" },
  failed: { tab: "Gagal", notify: "Gagal diproses" },
  awaiting_moments: { tab: "Perlu impor momen", notify: "Menunggu impor momen" },
};

function truncateTitle40(title: string | null): string {
  const clean = title?.trim() || "Project";
  if (clean.length <= 40) {
    return clean;
  }
  return `${clean.slice(0, 40)}…`;
}

export function buildTabTitle(
  active: ActivityActive[],
  finished: FinishedNotice | null,
): string {
  if (finished) {
    const label = NOTICE_TEXT[finished.status].tab;
    return `${label} · ${truncateTitle40(finished.title)}${TITLE_SUFFIX}`;
  }
  if (active.length === 0) {
    return BASE_TITLE;
  }
  const primary = active.find((item) => item.status === "processing") ?? active[0];
  let head: string;
  if (primary.status === "queued" || !primary.stage) {
    head = "Antre";
  } else {
    const stageLabel = STAGE_LABELS[primary.stage] ?? primary.stage;
    if (isJobProgressMeasured({ progress: primary.progress ?? 0, progress_detail: primary.progress_detail })) {
      const pct = Math.round(Math.min(100, Math.max(0, (primary.progress ?? 0) * 100)));
      head = `${pct}% ${stageLabel}`;
    } else {
      head = stageLabel;
    }
  }
  const extra = active.length > 1 ? ` (+${active.length - 1})` : "";
  return `${head}${extra}${TITLE_SUFFIX}`;
}

const FINISHED_STATUSES = new Set<string>(["ready", "failed", "awaiting_moments"]);

export function detectFinished(
  prevActiveIds: ReadonlySet<string>,
  data: ActivityOut,
): FinishedNotice[] {
  const currentActive = new Set(data.active.map((a) => a.id));
  const out: FinishedNotice[] = [];
  for (const r of data.recent) {
    if (
      prevActiveIds.has(r.id) &&
      !currentActive.has(r.id) &&
      FINISHED_STATUSES.has(r.status)
    ) {
      out.push({
        id: r.id,
        title: r.title ?? null,
        status: r.status as FinishedNotice["status"],
      });
    }
  }
  return out;
}
