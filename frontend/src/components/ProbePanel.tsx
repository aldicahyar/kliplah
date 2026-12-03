import type { ProbeResult } from "../api/projects";
import { formatClipDuration } from "../lib/format";
import { StatusNotice } from "./StatusNotice";

export interface ProbePanelProps {
  data: ProbeResult | undefined;
  isLoading: boolean;
  errorMessage: string | null;
}

/** Editorial summary panel for YouTube probe metadata, signals, subtitle plan, and estimates. */
export function ProbePanel({ data, isLoading, errorMessage }: ProbePanelProps) {
  if (!isLoading && !errorMessage && !data) {
    return null;
  }

  if (isLoading) {
    return (
      <section className="probe-panel" aria-live="polite">
        <p className="section-deck">Memeriksa informasi video YouTube...</p>
      </section>
    );
  }

  if (errorMessage) {
    return <StatusNotice role="alert" title="GAGAL MEMERIKSA VIDEO" message={errorMessage} />;
  }

  if (!data) {
    return null;
  }

  const manualSubs = data.subtitles?.manual ?? [];
  const autoSubs = data.subtitles?.auto ?? [];
  const translationLabel = data.subtitle_plan.needs_translation
    ? "Perlu terjemahan"
    : "Tanpa terjemahan";

  return (
    <section className="probe-panel" aria-label="Hasil pemeriksaan video">
      <div className="probe-head">
        <div>
          <div className="caps">HASIL PEMERIKSAAN VIDEO</div>
          <h3 className="probe-title">{data.title}</h3>
          <div className="byline">
            <span>{data.channel || "Kanal tidak diketahui"}</span>
            <span className="tabular">{formatClipDuration(data.duration)}</span>
          </div>
        </div>
      </div>

      <dl className="probe-grid">
        <div className="probe-item">
          <dt className="caps">SINYAL</dt>
          <dd>
            Heatmap: {data.has_heatmap ? "Tersedia" : "Tidak ada"} · Live chat:{" "}
            {data.has_live_chat ? "Tersedia" : "Tidak ada"}
          </dd>
        </div>

        <div className="probe-item">
          <dt className="caps">SUBTITEL TERSEDIA</dt>
          <dd>
            Manual: {manualSubs.length > 0 ? manualSubs.join(", ") : "Tidak ada"} · Otomatis:{" "}
            {autoSubs.length > 0 ? autoSubs.join(", ") : "Tidak ada"}
          </dd>
        </div>

        <div className="probe-item">
          <dt className="caps">RENCANA TRANSKRIP</dt>
          <dd>
            {data.subtitle_plan.source} ({data.subtitle_plan.language || "otomatis"}) ·{" "}
            {translationLabel} · Mesin terjemah: {data.translation_engine}
          </dd>
        </div>

        <div className="probe-item">
          <dt className="caps">ESTIMASI PROSES</dt>
          <dd className="tabular">
            {data.estimate.process_minutes} menit · {data.estimate.disk_gb} GB
          </dd>
        </div>
      </dl>

      {data.warnings && data.warnings.length > 0 ? (
        <div className="probe-warnings">
          <div className="caps">CATATAN VIDEO</div>
          <ul className="status-notice-list">
            {data.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
