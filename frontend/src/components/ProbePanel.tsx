import { Link } from "react-router-dom";
import type { LocalProbeResult, ProbeResolutionOption, ProbeResult } from "../api/projects";
import { describeBasis } from "../lib/estimates";
import { formatBytesMb, formatClipDuration, formatDiskGb } from "../lib/format";
import { StatusNotice } from "./StatusNotice";

export interface LocalProbePanelProps {
  data: LocalProbeResult | undefined;
  isLoading: boolean;
  errorMessage?: string | null;
  /** Free-RAM warning; the form passes it only when moments will run on Ollama. */
  ramWarning?: string | null;
}

/** Editorial metadata summary panel for inspected local video files (`ffprobe`). */
export function LocalProbePanel({ data, isLoading, errorMessage, ramWarning }: LocalProbePanelProps) {
  if (isLoading) {
    return (
      <section className="probe-panel" aria-live="polite">
        <p className="section-deck">Memeriksa metadata file video lokal...</p>
      </section>
    );
  }

  if (errorMessage) {
    return (
      <StatusNotice role="status" title="PEMERIKSAAN FILE LOKAL" message={errorMessage} />
    );
  }

  if (!data) {
    return null;
  }

  const resolutionLabel =
    typeof data.width === "number" && typeof data.height === "number"
      ? `${data.width}x${data.height}`
      : "Tidak diketahui";

  return (
    <section className="probe-panel" aria-label="Informasi file video lokal">
      <div className="probe-head">
        <div>
          <div className="caps">INFORMASI VIDEO LOKAL</div>
          <h3 className="probe-title">{data.title}</h3>
          <div className="byline">
            <span>{data.filename}</span>
            <span className="tabular">{formatClipDuration(data.duration)}</span>
          </div>
        </div>
      </div>

      <dl className="probe-grid">
        <div className="probe-item">
          <dt className="caps">RESOLUSI</dt>
          <dd className="tabular">{resolutionLabel}</dd>
        </div>

        <div className="probe-item">
          <dt className="caps">AUDIO</dt>
          <dd>{data.has_audio ? "Audio: Tersedia" : "Audio: Tidak ada"}</dd>
        </div>
      </dl>

      {ramWarning ? (
        <div className="probe-warnings">
          <div className="caps">CATATAN VIDEO</div>
          <ul className="status-notice-list">
            <li>{ramWarning}</li>
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export interface ProbePanelProps {
  data: ProbeResult | undefined;
  isLoading: boolean;
  errorMessage: string | null;
  selectedHeight?: number | null;
  onSelectHeight?: (height: number) => void;
}

/** Editorial summary panel for YouTube probe metadata, signals, subtitle plan, and estimates. */
export function ProbePanel({ data, isLoading, errorMessage, selectedHeight, onSelectHeight }: ProbePanelProps) {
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
  const resolutionOptions: ProbeResolutionOption[] = data.resolution_options ?? [];
  const selectedOpt =
    selectedHeight != null
      ? resolutionOptions.find((opt) => opt.height === selectedHeight)
      : undefined;
  const displayedBytes =
    selectedOpt !== undefined ? selectedOpt.estimated_bytes : data.estimated_download_bytes;
  const displayedEstimate = selectedOpt ?? data.estimate;
  const displayedWarnings = [
    ...(data.warnings ?? []),
    ...(selectedOpt?.disk_warning ? [selectedOpt.disk_warning] : []),
  ];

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
            {displayedEstimate.process_minutes} menit · {formatDiskGb(displayedEstimate.disk_gb)}
            {displayedEstimate.basis && displayedEstimate.basis.length > 0 ? (
              <span className="caps-note probe-basis">
                {describeBasis(displayedEstimate.basis)}
              </span>
            ) : null}
          </dd>
        </div>

        <div className="probe-item">
          <dt className="caps">UKURAN UNDUHAN</dt>
          <dd className="tabular">
            {typeof displayedBytes === "number" && displayedBytes > 0
              ? `Perkiraan unduhan: sekitar ${formatBytesMb(displayedBytes)}`
              : "Ukuran unduhan belum diketahui"}
          </dd>
        </div>
      </dl>

      {resolutionOptions.length > 0 && onSelectHeight ? (
        <div className="probe-resolution-row">
          <div className="caps">RESOLUSI UNDUHAN</div>
          <div className="probe-resolution-options" role="radiogroup" aria-label="Resolusi unduhan">
            {resolutionOptions.map((opt) => {
              const active = opt.height === selectedHeight;
              const sizeLabel =
                typeof opt.estimated_bytes === "number" && opt.estimated_bytes > 0
                  ? ` (${formatBytesMb(opt.estimated_bytes)})`
                  : "";
              return (
                <button
                  key={opt.height}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`hook-option${active ? " is-active" : ""}`}
                  onClick={() => onSelectHeight(opt.height)}
                >
                  {`${opt.label}${sizeLabel}`}
                </button>
              );
            })}
          </div>
          <p className="key-footnote">Resolusi lebih tinggi membuat Fokus wajah lebih tajam.</p>
        </div>
      ) : null}

      {displayedWarnings.length > 0 ? (
        <div className="probe-warnings">
          <div className="caps">CATATAN VIDEO</div>
          <ul className="status-notice-list">
            {displayedWarnings.map((warning) => (
              <li key={warning}>
                {warning}
                {warning.startsWith("Unduhan ini") ? (
                  <>
                    {" "}
                    <Link to="/penyimpanan">Kelola penyimpanan</Link>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
