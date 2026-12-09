import type { StageRate } from "../api/system";

export const STAGE_RATE_LABELS: Record<string, string> = {
  ingest: "Unduh & siapkan",
  audio: "Audio",
  transcribe: "Transkripsi",
  translate: "Terjemah",
  signals: "Sinyal chat",
  moments: "Momen (Ollama)",
  prepare: "Siapkan klip",
};

export function formatRate(r: StageRate): string {
  const base = `~${Math.round(r.sec_per_min)} dtk/menit`;
  if (r.fixed_sec > 0) {
    return `${base} + ${Math.round(r.fixed_sec)} dtk`;
  }
  return base;
}

export function formatBasis(r: StageRate): string {
  return r.source === "history" ? `${r.samples} proj` : "rumus";
}

export function estimateTotalSec(
  rates: StageRate[],
  o: {
    minutes: number;
    group: "utuh" | "potongan";
    whisperModel: string;
    momentSource: string;
  },
): number {
  const applicableStages = new Set(["ingest", "audio", "transcribe", "prepare"]);
  if (o.momentSource === "ollama") {
    applicableStages.add("moments");
  }
  const targetModel = o.whisperModel.trim().toLowerCase();
  let total = 0;
  for (const r of rates) {
    if (r.group !== o.group || !applicableStages.has(r.stage)) {
      continue;
    }
    if (r.stage === "transcribe" && (r.model ?? "").trim().toLowerCase() !== targetModel) {
      continue;
    }
    total += r.sec_per_min * o.minutes + r.fixed_sec;
  }
  return total;
}

export function describeBasis(basis: StageRate[]): string {
  if (basis.length === 0) {
    return "";
  }
  const historyItems = basis.filter((b) => b.source === "history");
  if (historyItems.length === 0) {
    return "Rumus bawaan";
  }
  if (historyItems.length === basis.length) {
    const minSamples = Math.min(...historyItems.map((b) => b.samples));
    return `Dari riwayat ${minSamples} project`;
  }
  const labels = historyItems.map((b) =>
    (STAGE_RATE_LABELS[b.stage] ?? b.stage).replace(/\s*\([^)]*\)/g, ""),
  );
  return `Sebagian dari riwayat (${labels.join(", ")}), sisanya rumus bawaan`;
}
