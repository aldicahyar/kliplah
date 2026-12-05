/** V2 P-14/P-20: turn the project's `ai_report` (how the AI moment search went) into plain UI text. */

export interface AiReportNotice {
  title: string;
  message: string;
  actionLabel: string;
  /** True when successful parts are reused from checkpoints and only the failed ones are asked again. */
  retryFailedOnly: boolean;
  role: "alert" | "status";
}

const REASON_TEXT: Record<string, string> = {
  out_of_memory: "memori tidak cukup",
  timeout: "model terlalu lama merespons",
  rate_limited: "batas laju penyedia AI",
  unavailable: "AI tidak tersedia",
};

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function durationNote(trimmed: number, dropped: number): string {
  const parts: string[] = [];
  if (trimmed > 0) parts.push(`${trimmed} momen dipangkas agar muat batas durasi`);
  if (dropped > 0) parts.push(`${dropped} momen dibuang karena durasinya tidak bisa disesuaikan`);
  return parts.length > 0 ? ` ${parts.join("; ")}.` : "";
}

export function describeAiReport(
  report: Record<string, unknown> | null | undefined,
): AiReportNotice | null {
  if (!report || typeof report !== "object" || typeof report.status !== "string") return null;
  const total = num(report.windows_total);
  const ok = num(report.windows_ok);
  const failed = Array.isArray(report.failed_windows) ? report.failed_windows.length : 0;
  const reason = typeof report.reason === "string" ? REASON_TEXT[report.reason] ?? "AI tidak tersedia" : null;
  const note = durationNote(num(report.trimmed), num(report.dropped_duration));

  if (report.status === "partial") {
    return {
      title: "ANALISIS AI SELESAI SEBAGIAN",
      message:
        `Analisis AI selesai sebagian: ${ok} dari ${total} bagian. ${failed} bagian gagal` +
        `${reason ? ` (${reason})` : ""}, jadi momen di bagian itu belum dicari.${note}`,
      actionLabel: "Ulangi bagian yang gagal",
      retryFailedOnly: true,
      role: "status",
    };
  }
  if (report.status === "failed") {
    return {
      title: "ANALISIS AI GAGAL",
      message:
        `Analisis AI gagal: ${reason ?? "AI tidak tersedia"}. Klip yang ada dipilih tanpa AI dari pergantian ` +
        "topik, bukan dari fokus project." +
        (report.reason === "out_of_memory" ? " Tutup aplikasi lain yang berat, lalu cari momen ulang." : ""),
      actionLabel: "Cari momen ulang",
      retryFailedOnly: false,
      role: "alert",
    };
  }
  if (report.status === "no_candidates") {
    return {
      title: "TIDAK ADA MOMEN AI YANG LOLOS",
      message: `AI tidak menemukan momen yang muat batas durasi, jadi klip dipilih tanpa AI.${note}`,
      actionLabel: "Cari momen ulang",
      retryFailedOnly: false,
      role: "status",
    };
  }
  return null;
}

/** Model tag for a clip: the no-AI fallback gets a readable label instead of `fallback:no_ai`. */
export function formatModelLabel(model: string | null | undefined): string | null {
  const m = model?.trim();
  if (!m) return null;
  if (m === "fallback:no_ai") return "TANPA AI (CADANGAN)";
  return `MODEL: ${m.toUpperCase()}`;
}

export interface MomentsProgressDetail {
  phase?: unknown;
  part?: unknown;
  total_parts?: unknown;
  failed_parts?: unknown;
}

/** Running Momen stage text, with failed parts counted (V2 P-14). */
export function momentsProgressText(detail: MomentsProgressDetail): string {
  const part = num(detail.part);
  const total = num(detail.total_parts);
  if (detail.phase === "materials") return `Menulis materi klip (${part} dari ${total})`;
  const failed = num(detail.failed_parts);
  return `Momen: ${part} dari ${total} bagian${failed > 0 ? ` · ${failed} bagian gagal` : ""}`;
}
