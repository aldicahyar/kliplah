import { useMemo, useState } from "react";
import { useStorageReport, type StorageProject } from "../api/storage";
import { AppShell } from "../components/AppShell";
import { StorageOrphans, StorageOverview, errorText } from "../components/StorageSection";
import { StorageProjectTable } from "../components/StorageProjectTable";

const PAGE_SIZE = 20;

type FilterKey = "all" | "active" | "archivable" | "archived";
type SortKey = "size" | "recent";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "Semua" },
  { key: "active", label: "Aktif" },
  { key: "archivable", label: "Bisa diarsipkan" },
  { key: "archived", label: "Diarsipkan" },
];
const SORTS: { key: SortKey; label: string }[] = [
  { key: "size", label: "Terbesar" },
  { key: "recent", label: "Terakhir dipakai" },
];

const ARCHIVED = new Set(["archived", "restoring"]);
const ARCHIVABLE = new Set(["ready", "cancelled"]);

function matches(p: StorageProject, filter: FilterKey): boolean {
  if (filter === "archived") return ARCHIVED.has(p.status);
  if (filter === "archivable") return ARCHIVABLE.has(p.status);
  if (filter === "active") return !ARCHIVED.has(p.status);
  return true;
}

/** `/penyimpanan`: every project with filters, sorting and paging; orphan folders; archived rows that open. */
export function StoragePage() {
  const report = useStorageReport();
  const [filter, setFilter] = useState<FilterKey>("all");
  const [sort, setSort] = useState<SortKey>("size");
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState<string | null>(null);
  const data = report.data;

  const rows = useMemo(() => {
    const list = (data?.projects ?? []).filter((p) => matches(p, filter));
    return sort === "size"
      ? [...list].sort((a, b) => b.usage.total - a.usage.total)
      : [...list].sort((a, b) => Date.parse(b.last_used_at) - Date.parse(a.last_used_at));
  }, [data, filter, sort]);
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const pageRows = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <AppShell summary="Pemakaian ruang Kliplah per project, folder sisa, dan arsip.">
      <header className="section-head">
        <div>
          <h1>Penyimpanan</h1>
          <p className="section-deck">
            Semua project beserta ukurannya. Arsip menghapus video sumber, proxy, dan audio; klip hasil render dan
            transkrip tetap tersimpan.
          </p>
        </div>
      </header>

      {report.isLoading ? <p className="standfirst">Mengukur folder data...</p> : null}
      {report.isError ? (
        <p className="storage-warning">Gagal mengukur penyimpanan: {errorText(report.error)}</p>
      ) : null}

      {data ? (
        <section className="settings-section storage-section" aria-label="Pemakaian penyimpanan">
          <StorageOverview data={data} message={message} />
          <div className="storage-controls">
            <div className="storage-filter" role="group" aria-label="Saring project">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className={filter === f.key ? "link-act is-active" : "link-act is-sub"}
                  aria-pressed={filter === f.key}
                  onClick={() => {
                    setFilter(f.key);
                    setPage(1);
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="storage-filter" role="group" aria-label="Urutkan project">
              {SORTS.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  className={sort === s.key ? "link-act is-active" : "link-act is-sub"}
                  aria-pressed={sort === s.key}
                  onClick={() => setSort(s.key)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          {pageRows.length === 0 ? (
            <p className="limits-note">Tidak ada project untuk saringan ini.</p>
          ) : (
            <StorageProjectTable
              projects={pageRows}
              archiveAfterDays={data.limits.archive_after_days}
              suggestions={new Set(data.archive_suggestions)}
              onMessage={setMessage}
            />
          )}
          {rows.length > PAGE_SIZE ? (
            <div className="storage-pager">
              <button
                type="button"
                className="link-act"
                disabled={current <= 1}
                onClick={() => setPage(current - 1)}
              >
                Sebelumnya
              </button>
              <span className="tabular">{`Halaman ${current} dari ${totalPages}`}</span>
              <button
                type="button"
                className="link-act"
                disabled={current >= totalPages}
                onClick={() => setPage(current + 1)}
              >
                Berikutnya
              </button>
            </div>
          ) : null}
          <StorageOrphans data={data} onMessage={setMessage} />
        </section>
      ) : null}
    </AppShell>
  );
}
