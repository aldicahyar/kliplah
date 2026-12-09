import type { components } from "../api/schema";

export type ClipCounts = components["schemas"]["ClipCountsOut"];

export const PROJECT_STATUS_LABELS: Record<string, string> = {
  queued: "ANTRE",
  processing: "MEMPROSES",
  awaiting_moments: "MENUNGGU MOMEN",
  ready: "SIAP",
  failed: "GAGAL",
  cancelled: "DIBATALKAN",
  archived: "DIARSIPKAN",
  restoring: "MEMULIHKAN",
};

export const FRAME_MODE_OPTIONS = [
  { value: "auto", label: "Otomatis" },
  { value: "full", label: "Penuh + blur" },
  { value: "face", label: "Fokus wajah" },
] as const;

export function formatFrameMode(mode: string | null | undefined): string {
  return FRAME_MODE_OPTIONS.find((opt) => opt.value === mode)?.label ?? "Otomatis";
}

export const STAGE_LABELS: Record<string, string> = {
  ingest: "Ingest",
  audio: "Audio",
  transcribe: "Transkrip",
  translate: "Terjemah",
  signals: "Sinyal",
  moments: "Momen",
  prepare: "Siapkan",
};

export const STAGES_ORDER = [
  "ingest",
  "audio",
  "transcribe",
  "translate",
  "signals",
  "moments",
  "prepare",
] as const;

export const CLIP_STATUS_LABELS: Record<string, string> = {
  proposed: "USULAN BARU",
  ready: "SIAP RENDER",
  approved: "DISETUJUI",
  rendering: "MERENDER",
  rendered: "SELESAI RENDER",
  render_failed: "RENDER GAGAL",
  rejected: "DITOLAK",
};

function clampWholeSeconds(sec: number): number {
  if (!Number.isFinite(sec) || sec < 0) {
    return 0;
  }
  return Math.floor(sec);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Format seconds as fixed `HH:MM:SS` timecode (e.g. `00:34:12`). */
export function formatTimecode(sec: number): string {
  const total = clampWholeSeconds(sec);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

/** Format clip duration as `MM:SS` under 1 hour, or `HH:MM:SS` at or above 1 hour. */
export function formatClipDuration(sec: number): string {
  const total = clampWholeSeconds(sec);
  if (total >= 3600) {
    return formatTimecode(total);
  }
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

/** Format clock duration (`MM:SS` for < 1 hour, `HH:MM:SS` for >= 1 hour). */
export function formatClock(sec: number): string {
  return formatClipDuration(sec);
}

/** Format project time ranges (`00:30:00–01:00:00`) or fallback total duration (`01:14:20`). */
export function formatRangeLabel(
  ranges: number[][] | null | undefined,
  fallbackDurationSec?: number | null,
): string {
  if (ranges && ranges.length > 0) {
    return ranges
      .map(([start, end]) => `${formatTimecode(start ?? 0)}–${formatTimecode(end ?? 0)}`)
      .join(", ");
  }
  if (
    typeof fallbackDurationSec === "number" &&
    Number.isFinite(fallbackDurationSec) &&
    fallbackDurationSec >= 0
  ) {
    return formatTimecode(fallbackDurationSec);
  }
  return "—";
}

function parseNonNegativeInt(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${label} harus berupa angka bulat non-negatif.`);
  }
  return Number.parseInt(raw, 10);
}

function parseNonNegativeNumber(raw: string, label: string): number {
  if (!/^\d+(?:\.\d+)?$/.test(raw)) {
    throw new Error(`${label} harus berupa angka non-negatif.`);
  }
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${label} tidak valid.`);
  }
  return parsed;
}

/** Parse `HH:MM:SS`, `MM:SS`, or plain `SS` into non-negative seconds. */
export function parseHmsToSeconds(input: string): number {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Format waktu tidak boleh kosong.");
  }

  const parts = trimmed.split(":").map((part) => part.trim());
  if (parts.length > 3 || parts.some((part) => part === "")) {
    throw new Error("Gunakan format waktu HH:MM:SS, MM:SS, atau detik.");
  }

  if (parts.length === 1) {
    return parseNonNegativeNumber(parts[0], "Detik");
  }

  if (parts.length === 2) {
    const minutes = parseNonNegativeInt(parts[0], "Menit");
    const seconds = parseNonNegativeNumber(parts[1], "Detik");
    if (seconds >= 60) {
      throw new Error("Nilai detik pada format MM:SS harus kurang dari 60.");
    }
    return minutes * 60 + seconds;
  }

  const hours = parseNonNegativeInt(parts[0], "Jam");
  const minutes = parseNonNegativeInt(parts[1], "Menit");
  const seconds = parseNonNegativeNumber(parts[2], "Detik");
  if (minutes >= 60 || seconds >= 60) {
    throw new Error("Nilai menit dan detik pada format HH:MM:SS harus kurang dari 60.");
  }
  return hours * 3600 + minutes * 60 + seconds;
}

/** Parse and validate `start`/`end` timecode pairs, returning `null` if all rows are blank. */
export function parseRangePairs(
  rows: Array<{ start: string; end: string }>,
): number[][] | null {
  const ranges: number[][] = [];
  for (const row of rows) {
    const startRaw = row.start.trim();
    const endRaw = row.end.trim();
    if (!startRaw && !endRaw) {
      continue;
    }
    if (!startRaw || !endRaw) {
      throw new Error("Setiap baris rentang harus memiliki waktu mulai dan selesai.");
    }
    const startSec = parseHmsToSeconds(startRaw);
    const endSec = parseHmsToSeconds(endRaw);
    if (endSec <= startSec) {
      throw new Error("Waktu selesai harus lebih besar dari waktu mulai.");
    }
    ranges.push([startSec, endSec]);
  }
  return ranges.length > 0 ? ranges : null;
}

const CLIP_COUNT_SEGMENTS: Array<{ key: keyof ClipCounts; label: string }> = [
  { key: "proposed", label: "menunggu tinjau" },
  { key: "ready", label: "siap render" },
  { key: "approved", label: "disetujui" },
  { key: "rendering", label: "sedang merender" },
  { key: "rendered", label: "selesai render" },
  { key: "render_failed", label: "gagal render" },
  { key: "rejected", label: "ditolak" },
];

const PROCESSING_STAGE_SUMMARIES: Record<string, string> = {
  audio: "Sedang mengekstrak audio dan jeda.",
  transcribe: "Sedang membuat transkrip.",
  translate: "Sedang menerjemahkan transkrip.",
  signals: "Sedang membaca sinyal video.",
  moments: "Sedang mencari momen klip.",
  prepare: "Sedang menyiapkan pratinjau dan thumbnail klip.",
};

export interface ClipCountsContext {
  status?: string;
  activeStage?: string | null;
  sourceType?: string;
}

/** Format stage or job elapsed seconds as compact Indonesian `s`, `mNs`, or `jMMm`. */
export function formatStageDuration(sec: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  if (total < 60) {
    return `${total}s`;
  }
  if (total < 3600) {
    return `${Math.floor(total / 60)}m${total % 60}s`;
  }
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  return `${hours}j${minutes}m`;
}

/** Format byte size into human-readable MB or GB. */
/** Disk estimate in GB from the backend (rounded to 0.1); below 0.1 it reads "< 0.1 GB", never "0 GB". */
export function formatDiskGb(gb: number): string {
  return Number.isFinite(gb) && gb >= 0.1 ? `${gb} GB` : "< 0.1 GB";
}

export function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 MB";
  }
  const gb = 1024 ** 3;
  const mb = 1024 ** 2;
  if (bytes >= gb) {
    return `${(bytes / gb).toFixed(1)} GB`;
  }
  if (bytes >= 10 * mb) {
    return `${Math.round(bytes / mb)} MB`;
  }
  return `${(bytes / mb).toFixed(1)} MB`;
}

/** Format download speed in bytes/sec as Indonesian KB/dtk or MB/dtk, or "mengukur..." when unavailable. */
export function formatDownloadSpeed(speedBps: number | null | undefined): string {
  if (typeof speedBps !== "number" || !Number.isFinite(speedBps) || speedBps <= 0) {
    return "mengukur...";
  }
  const mb = 1024 ** 2;
  if (speedBps >= mb) {
    return `${(speedBps / mb).toFixed(1).replace(".", ",")} MB/dtk`;
  }
  return `${Math.max(1, Math.round(speedBps / 1024))} KB/dtk`;
}

/** Parse ISO timestamp and return clamped elapsed whole seconds since `isoString`, or `null`. */
export function formatElapsedSince(
  isoString: string | null | undefined,
  nowMs: number,
): number | null {
  if (!isoString) {
    return null;
  }
  const ms = Date.parse(isoString);
  if (Number.isNaN(ms) || !Number.isFinite(nowMs)) {
    return null;
  }
  return Math.max(0, Math.floor((nowMs - ms) / 1000));
}

/** Format an Indonesian stall warning when elapsed time since progress exceeds `thresholdSec` (default 60s). */
export function formatStallNotice(
  lastProgressAt: string | null | undefined,
  fallbackAt: string | null | undefined,
  nowMs: number,
  thresholdSec = 60,
): string | null {
  const ts = lastProgressAt || fallbackAt;
  const elapsed = formatElapsedSince(ts, nowMs);
  if (elapsed !== null && elapsed > thresholdSec) {
    return `Tidak ada kemajuan sejak ${formatStageDuration(elapsed)} lalu`;
  }
  return null;
}

function formatEmptyClipCountsContext(context: ClipCountsContext): string {
  switch (context.status) {
    case "queued":
      return "Menunggu antrean proses.";
    case "awaiting_moments":
      return "Menunggu impor daftar momen.";
    case "failed":
      return "Proses berhenti sebelum klip dibuat.";
    case "ready":
      return "Tidak ada klip yang memenuhi batas durasi.";
    case "processing": {
      if (context.activeStage === "ingest") {
        return context.sourceType === "upload"
          ? "Sedang menyiapkan video unggahan."
          : "Sedang mengunduh video.";
      }
      if (context.activeStage && context.activeStage in PROCESSING_STAGE_SUMMARIES) {
        return PROCESSING_STAGE_SUMMARIES[context.activeStage];
      }
      return "Sedang memproses video.";
    }
    default:
      return "Belum ada klip yang dibuat.";
  }
}

/** Format clip counts into natural Indonesian summary prose. */
export function formatClipCountsSentence(
  counts: ClipCounts,
  context?: ClipCountsContext,
): string {
  const parts = CLIP_COUNT_SEGMENTS.filter(({ key }) => counts[key] > 0).map(
    ({ key, label }) => `${counts[key]} ${label}`,
  );
  if (parts.length === 0) {
    return context ? formatEmptyClipCountsContext(context) : "Belum ada klip yang dibuat.";
  }
  return `${parts.join(" · ")}.`;
}
