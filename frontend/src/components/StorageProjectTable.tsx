import { Fragment, useState } from "react";
import { ApiError } from "../api/client";
import { formatSize, useArchiveProject, type StorageProject } from "../api/storage";
import { PROJECT_STATUS_LABELS } from "../lib/format";
import { ConfirmDialog } from "./ConfirmDialog";
import { useNotice } from "./notice/NoticeProvider";
import { RestoreButton } from "./RestoreButton";

const ARCHIVABLE = new Set(["ready", "cancelled"]);
const USAGE_COLUMNS: { key: "source" | "proxy" | "audio" | "clips"; label: string }[] = [
  { key: "source", label: "Sumber" },
  { key: "proxy", label: "Proxy" },
  { key: "audio", label: "Audio" },
  { key: "clips", label: "Klip render" },
];
const DELETED_LABELS: Record<string, string> = {
  source: "Video sumber",
  proxy: "Proxy pratinjau",
  audio: "Audio",
  upload: "File unggahan asli",
};

/** Clip statuses in review order, with the words used in "N klip <label> (skor ...)". */
const CLIP_LINE_LABELS: [string, string][] = [
  ["proposed", "usulan"],
  ["ready", "siap render"],
  ["approved", "disetujui"],
  ["rendering", "sedang dirender"],
  ["render_failed", "gagal render"],
  ["rendered", "hasil render"],
  ["rejected", "ditolak"],
];

interface ClipLine {
  status: string;
  text: string;
}

/** One line per clip status present: "2 klip usulan (skor 81, 55)". */
function clipLines(p: StorageProject): ClipLine[] {
  const known = new Set(CLIP_LINE_LABELS.map(([s]) => s));
  const extra = Object.keys(p.clip_counts)
    .filter((s) => !known.has(s))
    .map((s): [string, string] => [s, s]);
  return [...CLIP_LINE_LABELS, ...extra].flatMap(([status, label]) => {
    const n = p.clip_counts[status] ?? 0;
    if (n <= 0) {
      return [];
    }
    const scores = p.clip_scores
      .filter((c) => c.status === status)
      .map((c) => c.score)
      .sort((a, b) => b - a);
    const tail = scores.length > 0 ? ` (skor ${scores.join(", ")})` : "";
    return [{ status, text: `${n} klip ${label}${tail}` }];
  });
}

function ClipLineItems({ project, withRenderSize }: { project: StorageProject; withRenderSize: boolean }) {
  const lines = clipLines(project);
  if (lines.length === 0) {
    return (
      <li>
        <span>Belum ada klip</span>
      </li>
    );
  }
  return (
    <>
      {lines.map((line) => (
        <li key={line.status}>
          <span>{line.text}</span>
          {withRenderSize && line.status === "rendered" ? (
            <span className="tabular">{formatSize(project.usage.clips)}</span>
          ) : null}
        </li>
      ))}
    </>
  );
}

interface ArchiveNote {
  archived_at?: string;
  freed_bytes?: number;
  deleted?: Record<string, number>;
  clip_counts?: Record<string, number>;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) {
    return "-";
  }
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "-"
    : d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

function heavyBytes(p: StorageProject): number {
  return p.usage.source + p.usage.proxy + p.usage.audio;
}

function unrenderedWarning(p: StorageProject): string | null {
  if (p.unrendered_count <= 0) {
    return null;
  }
  const tail =
    p.source_type === "youtube" && p.youtube_url
      ? "baru bisa dirender kalau video dipulihkan."
      : "tidak bisa dirender lagi.";
  return `${p.unrendered_count} klip belum dirender. Setelah diarsipkan, klip ini ${tail}`;
}

/** Details shown in the archive confirmation: what goes, what stays, and unrendered clips. */
function ArchiveDetails({ project }: { project: StorageProject }) {
  const warning = unrenderedWarning(project);
  return (
    <div className="archive-detail">
      <div>
        <div className="caps">Dihapus</div>
        <ul className="archive-detail-list">
          <li>
            <span>Video sumber</span>
            <span className="tabular">{formatSize(project.usage.source)}</span>
          </li>
          <li>
            <span>Proxy pratinjau</span>
            <span className="tabular">{formatSize(project.usage.proxy)}</span>
          </li>
          <li>
            <span>Audio</span>
            <span className="tabular">{formatSize(project.usage.audio)}</span>
          </li>
          <li className="archive-detail-total">
            <span>Total</span>
            <span className="tabular">{formatSize(heavyBytes(project))}</span>
          </li>
        </ul>
      </div>
      <div>
        <div className="caps">Disimpan</div>
        <ul className="archive-detail-list">
          <ClipLineItems project={project} withRenderSize />
          <li>
            <span>Transkrip dan hasil analisis</span>
          </li>
          {project.youtube_url ? (
            <li>
              <span>Link video asli</span>
              <a href={project.youtube_url} target="_blank" rel="noreferrer">
                Buka video asli
              </a>
            </li>
          ) : null}
        </ul>
      </div>
      {warning ? <p className="storage-warning">{warning}</p> : null}
    </div>
  );
}

/** Expanded archived row: the archive note, what is left now, link to the original video, restore. */
function ArchivedDetails({ project }: { project: StorageProject }) {
  const note = (project.archive_note ?? {}) as ArchiveNote;
  const deleted = Object.entries(note.deleted ?? {}).filter(([, bytes]) => bytes > 0);
  return (
    <div className="archive-detail archive-detail--row">
      <p className="storage-summary">
        {note.archived_at
          ? `Diarsipkan ${formatDate(note.archived_at)}, ${formatSize(note.freed_bytes ?? 0)} dibebaskan`
          : "Diarsipkan (catatan arsip tidak tersedia)"}
      </p>
      <div>
        <div className="caps">Dihapus</div>
        {deleted.length > 0 ? (
          <ul className="archive-detail-list">
            {deleted.map(([kind, bytes]) => (
              <li key={kind}>
                <span>{DELETED_LABELS[kind] ?? kind}</span>
                <span className="tabular">{formatSize(bytes)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="limits-note">Tidak ada rincian.</p>
        )}
      </div>
      <div>
        <div className="caps">Klip</div>
        <ul className="archive-detail-list">
          <ClipLineItems project={project} withRenderSize={false} />
        </ul>
      </div>
      <div>
        <div className="caps">Tersisa</div>
        <ul className="archive-detail-list">
          <li>
            <span>Klip hasil render</span>
            <span className="tabular">{formatSize(project.usage.clips)}</span>
          </li>
          <li>
            <span>Transkrip, analisis, dan berkas lain</span>
            <span className="tabular">{formatSize(project.usage.other)}</span>
          </li>
        </ul>
      </div>
      {project.youtube_url ? (
        <div className="archive-detail-actions">
          <a href={project.youtube_url} target="_blank" rel="noreferrer" className="link-act">
            Buka video asli
          </a>
          {project.status === "archived" ? <RestoreButton projectId={project.id} /> : null}
        </div>
      ) : (
        <p className="limits-note">
          {`${project.original_filename ?? "File asli"}: file unggahan, unggah ulang lewat project baru.`}
        </p>
      )}
    </div>
  );
}

export interface StorageProjectTableProps {
  projects: StorageProject[];
  archiveAfterDays: number;
  suggestions: Set<string>;
  onFailure: (message: string | null) => void;
}

/** Per-project usage table with confirmed archiving and expandable archived rows. */
export function StorageProjectTable({ projects, archiveAfterDays, suggestions, onFailure }: StorageProjectTableProps) {
  const archive = useArchiveProject();
  const { pushNotice } = useNotice();
  const [target, setTarget] = useState<StorageProject | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });

  const handleArchive = () => {
    if (!target) {
      return;
    }
    onFailure(null);
    archive.mutate(target.id, {
      onSuccess: (res) => {
        if (res.failed.length > 0) {
          onFailure(`${res.failed.length} berkas tidak bisa dihapus (sedang dipakai). Coba lagi nanti.`);
        } else {
          pushNotice({ message: `Project diarsipkan, ${formatSize(res.freed_bytes)} dibebaskan.` });
        }
        setTarget(null);
      },
      onError: (err) => {
        onFailure(err instanceof ApiError || err instanceof Error ? err.message : "Gagal mengarsipkan project.");
        setTarget(null);
      },
    });
  };

  const archiveBody = target
    ? `Video sumber, proxy, dan audio dihapus (${formatSize(heavyBytes(target))}). Klip hasil render dan transkrip ` +
      (target.youtube_url
        ? "tetap tersimpan. Cari momen ulang dan render baru bisa dilakukan lagi setelah video dipulihkan."
        : "tetap tersimpan. Cari momen ulang dan render ulang tidak bisa dilakukan lagi.")
    : "";

  return (
    <>
      <div className="storage-table-wrap">
        <table className="limits-table storage-table" aria-label="Pemakaian per project">
          <thead>
            <tr>
              <th scope="col" className="caps">Judul</th>
              <th scope="col" className="caps">Status</th>
              <th scope="col" className="caps">Total</th>
              {USAGE_COLUMNS.map((c) => (
                <th key={c.key} scope="col" className="caps">
                  {c.label}
                </th>
              ))}
              <th scope="col" className="caps">Terakhir dipakai</th>
              <th scope="col" className="caps">
                <span className="sr-only">Aksi</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => {
              const isArchived = p.status === "archived" || p.status === "restoring";
              const open = expanded.has(p.id);
              return (
                <Fragment key={p.id}>
                  <tr>
                    <td>
                      <div className="limits-platform">{p.title}</div>
                      {suggestions.has(p.id) ? (
                        <div className="limits-note">Selesai lebih dari {archiveAfterDays} hari</div>
                      ) : null}
                    </td>
                    <td className="caps">{PROJECT_STATUS_LABELS[p.status] ?? p.status.toUpperCase()}</td>
                    <td className="tabular limits-current">{formatSize(p.usage.total)}</td>
                    {USAGE_COLUMNS.map((c) => (
                      <td key={c.key} className="tabular">
                        {formatSize(p.usage[c.key])}
                      </td>
                    ))}
                    <td className="tabular">{formatDate(p.last_used_at)}</td>
                    <td>
                      {ARCHIVABLE.has(p.status) ? (
                        <button type="button" className="btn-outline" onClick={() => setTarget(p)}>
                          Arsipkan
                        </button>
                      ) : isArchived ? (
                        <button
                          type="button"
                          className="link-act"
                          aria-expanded={open}
                          onClick={() => toggle(p.id)}
                        >
                          {open ? "Tutup rincian" : "Rincian"}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                  {isArchived && open ? (
                    <tr className="storage-detail-row">
                      <td colSpan={9}>
                        <ArchivedDetails project={p} />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={target !== null}
        title="Arsipkan project?"
        body={archiveBody}
        confirmLabel="Ya, arsipkan"
        cancelLabel="Kembali"
        pending={archive.isPending}
        onConfirm={handleArchive}
        onClose={() => setTarget(null)}
      >
        {target ? <ArchiveDetails project={target} /> : null}
      </ConfirmDialog>
    </>
  );
}
