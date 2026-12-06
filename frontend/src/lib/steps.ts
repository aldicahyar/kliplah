import type { JobStep } from "../api/projects";

export const STEP_STATUS_ICON: Record<string, string> = {
  done: "✓",
  running: "●",
  pending: "○",
  failed: "×",
  retried: "↻",
  cached: "=",
  interrupted: "!",
  skipped: "–",
  cancelled: "–",
};

export const STEP_STATUS_LABELS: Record<string, string> = {
  done: "selesai",
  running: "berjalan",
  pending: "belum",
  failed: "gagal",
  retried: "dicoba ulang",
  cached: "dari cache",
  interrupted: "terputus",
  skipped: "dilewati",
  cancelled: "dibatalkan",
};

export const ACTIVITY_LABELS: Record<string, string> = {
  reading: "AI membaca bagian ini… (biasanya 1–3 mnt)",
  writing: "AI menulis jawaban",
  checking: "Memeriksa kandidat",
  reframe: "Deteksi wajah",
  layout: "Tata letak",
  thumbnail: "Thumbnail",
};

/** Format whole seconds in natural Indonesian words (`40 dtk`, `9 mnt 40 dtk`, `1 jam 10 mnt`). */
export function formatStepDuration(sec: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  if (total < 60) {
    return `${total} dtk`;
  }
  if (total < 3600) {
    const mins = Math.floor(total / 60);
    const remSec = total % 60;
    return remSec > 0 ? `${mins} mnt ${remSec} dtk` : `${mins} mnt`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const remSec = total % 60;
  if (mins > 0) {
    return `${hours} jam ${mins} mnt`;
  }
  return remSec > 0 ? `${hours} jam ${remSec} dtk` : `${hours} jam`;
}

/** Format remaining-time estimate in Indonesian (`menghitung…`, `±40 dtk`, `±58 mnt`, `±1 jam 10 mnt`). */
export function formatEta(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) {
    return "menghitung…";
  }
  const wholeSec = Math.round(sec);
  if (wholeSec < 60) {
    return `±${wholeSec} dtk`;
  }
  const totalMins = Math.round(sec / 60);
  if (totalMins < 60) {
    return `±${totalMins} mnt`;
  }
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `±${hours} jam ${mins} mnt` : `±${hours} jam`;
}

/** Stall warning threshold: 300s while AI reads a large prompt, 60s for all other activities/stages. */
export function stallThresholdSec(activity: string | null | undefined): number {
  return activity === "reading" ? 300 : 60;
}

/** Compute elapsed duration in seconds for a closed `JobStep`, or `null` if timestamps are missing. */
export function getStepDurationSec(step: JobStep): number | null {
  if (!step.started_at || !step.finished_at) {
    return null;
  }
  const startMs = Date.parse(step.started_at);
  const endMs = Date.parse(step.finished_at);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return null;
  }
  return Math.max(0, Math.round((endMs - startMs) / 1000));
}

function formatPartRanges(nums: number[]): string {
  const sorted = Array.from(new Set(nums)).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return "";
  }
  const ranges: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (cur === end + 1) {
      end = cur;
    } else {
      ranges.push(start === end ? String(start) : `${start}–${end}`);
      start = cur;
      end = cur;
    }
  }
  ranges.push(start === end ? String(start) : `${start}–${end}`);
  return ranges.join(", ");
}

const COMPLETED_PART_STATUSES = new Set(["done", "cached", "retried"]);
const CANDIDATE_PART_STATUSES = new Set(["done", "cached"]);

/** Summarize completed part steps into one concise Indonesian line (empty string when none completed). */
export function summarizeDoneParts(steps: JobStep[]): string {
  const completedParts: number[] = [];
  const doneDurations: number[] = [];
  const retriedParts: number[] = [];
  let candidateCount = 0;

  for (const step of steps) {
    if (CANDIDATE_PART_STATUSES.has(step.status)) {
      const cands = step.detail && typeof step.detail === "object" ? step.detail.candidates : null;
      if (Array.isArray(cands)) {
        candidateCount += cands.length;
      }
    }

    if (step.key === "moments.window_half" || typeof step.part !== "number") {
      continue;
    }
    if (!COMPLETED_PART_STATUSES.has(step.status)) {
      continue;
    }

    completedParts.push(step.part);

    if (step.status === "done") {
      const dur = getStepDurationSec(step);
      if (dur !== null) {
        doneDurations.push(dur);
      }
    } else if (step.status === "retried") {
      retriedParts.push(step.part);
    }
  }

  if (completedParts.length === 0) {
    return "";
  }

  const segments: string[] = [`Selesai: bagian ${formatPartRanges(completedParts)}`];

  if (doneDurations.length > 0) {
    const avgSec = doneDurations.reduce((acc, v) => acc + v, 0) / doneDurations.length;
    segments.push(`rata-rata ${formatStepDuration(avgSec)}`);
  }

  if (candidateCount > 0) {
    segments.push(`${candidateCount} kandidat`);
  }

  if (retriedParts.length > 0) {
    segments.push(`bagian ${formatPartRanges(retriedParts)} dicoba ulang`);
  }

  return segments.join(" · ");
}
