import type { components } from "../api/schema";

export type ClipCounts = components["schemas"]["ClipCountsOut"];

export const PROJECT_STATUS_LABELS: Record<string, string> = {
  queued: "ANTRE",
  processing: "MEMPROSES",
  awaiting_moments: "MENUNGGU MOMEN",
  ready: "SIAP",
  failed: "GAGAL",
};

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

/** Format clip counts into natural Indonesian summary prose. */
export function formatClipCountsSentence(counts: ClipCounts): string {
  const parts = CLIP_COUNT_SEGMENTS.filter(({ key }) => counts[key] > 0).map(
    ({ key, label }) => `${counts[key]} ${label}`,
  );
  if (parts.length === 0) {
    return "Belum ada klip yang dibuat.";
  }
  return `${parts.join(" · ")}.`;
}
