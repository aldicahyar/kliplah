import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../api/client";
import {
  formatGb,
  formatSize,
  useCleanupOrphans,
  useStorageReport,
  useUpdateStorageLimits,
  type StorageLimits,
  type StorageReport,
} from "../api/storage";
import { ConfirmDialog } from "./ConfirmDialog";
import { StorageProjectTable, formatDate } from "./StorageProjectTable";

export const SETTINGS_TOP_PROJECTS = 4;

const LIMIT_FIELDS: { key: keyof StorageLimits; label: string }[] = [
  { key: "data_max_gb", label: "Batas data Kliplah (GB)" },
  { key: "disk_min_free_gb", label: "Batas sisa disk (GB)" },
  { key: "archive_after_days", label: "Saran arsip (hari)" },
];

type LimitsDraft = Record<keyof StorageLimits, string>;

function toDraft(limits: StorageLimits): LimitsDraft {
  return {
    data_max_gb: String(limits.data_max_gb),
    disk_min_free_gb: String(limits.disk_min_free_gb),
    archive_after_days: String(limits.archive_after_days),
  };
}

function parseLimit(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const n = Number(trimmed);
  return n >= 1 && n <= 10000 ? n : null;
}

export function errorText(err: unknown): string {
  return err instanceof ApiError || err instanceof Error ? err.message : "Terjadi kesalahan.";
}

/** Summary line, warnings and the last action message. */
export function StorageOverview({ data, message }: { data: StorageReport; message: string | null }) {
  const modelsTotal = (data.models.ollama ?? 0) + (data.models.whisper ?? 0) + (data.models.face ?? 0);
  return (
    <>
      <p className="storage-summary tabular">
        {`Data Kliplah ${formatGb(data.data_total_bytes)} · Model AI ${formatGb(modelsTotal)} · Sisa disk ${formatGb(
          data.disk_free_bytes,
        )}`}
      </p>
      {data.warnings.map((w) => (
        <p key={w} className="storage-warning">
          {w}
        </p>
      ))}
      {message ? (
        <p className="storage-message" role="status">
          {message}
        </p>
      ) : null}
    </>
  );
}

/** Orphan folders with a confirmed "Bersihkan sisa". */
export function StorageOrphans({ data, onMessage }: { data: StorageReport; onMessage: (m: string) => void }) {
  const cleanup = useCleanupOrphans();
  const [confirm, setConfirm] = useState(false);
  const orphanBytes = data.orphans.reduce((sum, o) => sum + o.bytes, 0);

  const handleCleanup = () => {
    cleanup.mutate(
      data.orphans.map((o) => o.path_name),
      {
        onSuccess: (res) => {
          onMessage(
            res.failed.length > 0
              ? `${res.failed.length} berkas tidak bisa dihapus (sedang dipakai). Coba lagi nanti.`
              : `${res.removed.length} folder sisa dihapus, ${formatSize(res.freed_bytes)} dibebaskan.`,
          );
          setConfirm(false);
        },
        onError: (err) => {
          onMessage(errorText(err));
          setConfirm(false);
        },
      },
    );
  };

  return (
    <div className="storage-orphans">
      <div className="settings-section-head">
        <h3 className="storage-subhead">Folder sisa</h3>
        <button
          type="button"
          className="btn-outline"
          disabled={data.orphans.length === 0 || cleanup.isPending}
          onClick={() => setConfirm(true)}
        >
          Bersihkan sisa
        </button>
      </div>
      {data.orphans.length === 0 ? (
        <p className="limits-note">Tidak ada folder sisa.</p>
      ) : (
        <ul className="storage-orphan-list">
          {data.orphans.map((o) => (
            <li key={o.path_name}>
              <span className="storage-orphan-name">{o.path_name}</span>
              <span className="tabular">{formatSize(o.bytes)}</span>
              <span className="tabular">{formatDate(o.modified_at)}</span>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={confirm}
        title="Bersihkan folder sisa?"
        body={`Hapus ${data.orphans.length} folder sisa (${formatSize(
          orphanBytes,
        )})? Folder ini tidak terhubung ke project mana pun.`}
        confirmLabel="Ya, hapus"
        cancelLabel="Kembali"
        pending={cleanup.isPending}
        onConfirm={handleCleanup}
        onClose={() => setConfirm(false)}
      />
    </div>
  );
}

function StorageLimitsForm({ data, onMessage }: { data: StorageReport; onMessage: (m: string) => void }) {
  const saveLimits = useUpdateStorageLimits();
  const [draft, setDraft] = useState<LimitsDraft>(() => toDraft(data.limits));
  const [error, setError] = useState<string | null>(null);

  const handleSave = (event: FormEvent) => {
    event.preventDefault();
    const parsed = LIMIT_FIELDS.map(({ key }) => [key, parseLimit(draft[key])] as const);
    if (parsed.some(([, v]) => v === null)) {
      setError("Batas harus bilangan bulat 1 sampai 10000.");
      return;
    }
    setError(null);
    saveLimits.mutate(Object.fromEntries(parsed) as StorageLimits, {
      onSuccess: (saved) => {
        setDraft(toDraft(saved));
        onMessage("Batas penyimpanan disimpan.");
      },
      onError: (err) => setError(errorText(err)),
    });
  };

  return (
    <form className="storage-limits" onSubmit={handleSave} noValidate>
      <h3 className="storage-subhead">Batas pengingat</h3>
      <div className="storage-limits-fields">
        {LIMIT_FIELDS.map(({ key, label }) => (
          <label key={key} className="storage-limit-field">
            <span className="caps">{label}</span>
            <input
              type="number"
              min={1}
              max={10000}
              className="editorial-input tabular limits-input"
              value={draft[key]}
              onWheel={(event) => event.currentTarget.blur()}
              onChange={(event) => setDraft((prev) => ({ ...prev, [key]: event.target.value }))}
            />
          </label>
        ))}
        <button type="submit" className="btn-outline" disabled={saveLimits.isPending}>
          Simpan batas
        </button>
      </div>
      {error ? (
        <p className="storage-warning" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** Pengaturan > Penyimpanan: summary, the 4 largest projects, a link to `/penyimpanan`, and reminder limits. */
export function StorageSection() {
  const headingId = useId();
  const report = useStorageReport();
  const [message, setMessage] = useState<string | null>(null);
  const data = report.data;

  useEffect(() => {
    if (data && typeof window !== "undefined" && window.location.hash === "#penyimpanan") {
      document.getElementById("penyimpanan")?.scrollIntoView?.({ block: "start" });
    }
  }, [data]);

  const top = data ? data.projects.slice(0, SETTINGS_TOP_PROJECTS) : [];

  return (
    <section id="penyimpanan" className="settings-section storage-section" aria-labelledby={headingId}>
      <div className="settings-section-head">
        <div>
          <h2 id={headingId}>Penyimpanan</h2>
          <p className="section-deck">Ruang yang dipakai Kliplah. Pembersihan dan arsip selalu meminta konfirmasi.</p>
        </div>
      </div>

      {report.isLoading ? <p className="standfirst">Mengukur folder data...</p> : null}
      {report.isError ? (
        <p className="storage-warning">Gagal mengukur penyimpanan: {errorText(report.error)}</p>
      ) : null}

      {data ? (
        <>
          <StorageOverview data={data} message={message} />
          <StorageProjectTable
            projects={top}
            archiveAfterDays={data.limits.archive_after_days}
            suggestions={new Set(data.archive_suggestions)}
            onMessage={setMessage}
          />
          <p>
            <Link to="/penyimpanan" className="link-act">
              {`Kelola penyimpanan (${data.projects.length} project)`}
            </Link>
          </p>
          <StorageLimitsForm data={data} onMessage={setMessage} />
        </>
      ) : null}
    </section>
  );
}
