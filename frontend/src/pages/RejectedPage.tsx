import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useBulkClips, useClips, useRestoreClip } from "../api/clips";
import { useProjects } from "../api/projects";
import { usePlatformLimits } from "../api/system";
import { AppShell } from "../components/AppShell";
import { ClipEntry } from "../components/ClipEntry";
import { EditorialDropdown } from "../components/EditorialDropdown";
import { LoadingRule } from "../components/LoadingRule";
import { useNotice } from "../components/notice/NoticeProvider";
import { latestFailure } from "../lib/latestFailure";
import { StatusNotice } from "../components/StatusNotice";
import { resolveProjectSearchTitle } from "../lib/search";
import { useHighlightScroll, useLocateHighlightPage } from "../lib/useHighlightScroll";

const PAGE_SIZE = 20;

/** Editorial Rejected Archive page (`/ditolak`) with strikethrough muted ink and restore actions. */
export function RejectedPage() {
  const [searchParams] = useSearchParams();
  const highlightId = searchParams.get("highlight");
  const [projectId, setProjectId] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkFailure, setBulkFailure] = useState<string | null>(null);
  const { pushNotice } = useNotice();

  const projectsQuery = useProjects({ refetchInterval: false });
  const platformLimitsQuery = usePlatformLimits();
  const clipsQuery = useClips({
    status: "rejected",
    project_id: projectId || null,
    sort: "created_desc",
    page,
    page_size: PAGE_SIZE,
  });

  const restoreMutation = useRestoreClip();
  const bulkMutation = useBulkClips();

  const items = clipsQuery.data?.items ?? [];
  const total = clipsQuery.data?.total ?? 0;
  const serverTotalPages = clipsQuery.data?.total_pages;

  const highlightQueryParams = useMemo(
    () => ({
      status: "rejected",
      project_id: projectId || null,
      sort: "created_desc",
    }),
    [projectId],
  );
  useLocateHighlightPage({
    highlightId,
    items,
    page,
    pageSize: PAGE_SIZE,
    totalPages: serverTotalPages ?? 0,
    isLoading: clipsQuery.isLoading,
    queryParams: highlightQueryParams,
    setPage,
  });
  useHighlightScroll("clip", highlightId, items);
  const totalPages = Math.max(1, serverTotalPages ?? 1);

  const anyMutationPending = restoreMutation.isPending || bulkMutation.isPending;

  const activeError =
    clipsQuery.error?.message ||
    latestFailure([
      { message: restoreMutation.error?.message, at: restoreMutation.submittedAt },
      { message: bulkMutation.error?.message ?? bulkFailure, at: bulkMutation.submittedAt },
    ]);

  const handleToggleSelect = (clipId: string) => {
    setSelectedIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId],
    );
  };

  const handleRestoreSingle = (clipId: string) => {
    setBulkFailure(null);
    restoreMutation.mutate(clipId, {
      onSuccess: () => {
        setSelectedIds((prev) => prev.filter((id) => id !== clipId));
        pushNotice({ message: "Klip dipulihkan ke antrean tinjau." });
      },
    });
  };

  const handleBulkRestore = () => {
    if (selectedIds.length === 0) return;
    setBulkFailure(null);
    bulkMutation.mutate(
      { ids: selectedIds, action: "restore" },
      {
        onSuccess: (res) => {
          setSelectedIds([]);
          if (res.ok.length > 0) {
            pushNotice({ message: `${res.ok.length} klip dipulihkan ke antrean tinjau.` });
          }
          const failed = Object.keys(res.errors ?? {}).length;
          if (failed > 0) setBulkFailure(`${failed} klip gagal dipulihkan.`);
        },
      },
    );
  };

  const sidebarExtra = (
    <div className="filter-rail">
      <div className="rail-field">
        <label htmlFor="filter-project" className="caps">
          Project
        </label>
        <EditorialDropdown
          id="filter-project"
          variant="rail"
          ariaLabel="Project"
          value={projectId}
          options={[
            { value: "", label: "Semua project" },
            ...(projectsQuery.data ?? []).map((proj) => ({
              value: proj.id,
              label: resolveProjectSearchTitle(proj),
            })),
          ]}
          onChange={(nextValue) => {
            setProjectId(nextValue);
            setPage(1);
            setSelectedIds([]);
          }}
        />
      </div>
    </div>
  );

  return (
    <AppShell
      summary="Arsip klip yang disingkirkan dari antrean tinjau dan dapat dipulihkan kapan saja."
      sidebarExtra={sidebarExtra}
    >
      <header className="section-head">
        <div>
          <h1>Ditolak</h1>
          <p className="section-deck">
            {clipsQuery.isLoading
              ? "Memuat arsip klip ditolak."
              : `${total} klip berada di arsip ditolak.`}
          </p>
        </div>

        <div className="review-toolbar">
          <button
            type="button"
            className="btn-outline"
            disabled={selectedIds.length === 0 || anyMutationPending}
            onClick={handleBulkRestore}
          >
            Pulihkan terpilih ke antrean tinjau
          </button>
        </div>
      </header>

      {activeError ? (
        <StatusNotice role="alert" title="GAGAL MEMUAT ARSIP DITOLAK" message={activeError} />
      ) : null}

      {clipsQuery.isLoading ? (
        <LoadingRule label="Memuat arsip klip ditolak" />
      ) : items.length === 0 ? (
        <StatusNotice
          role="status"
          title="ARSIP DITOLAK KOSONG"
          message="Belum ada klip yang ditolak."
        />
      ) : (
        <div className="clip-list">
          {items.map((clip) => (
            <ClipEntry
              key={clip.id}
              variant="compact"
              rejected
              clip={clip}
              highlighted={highlightId === clip.id}
              selected={selectedIds.includes(clip.id)}
              onToggleSelect={handleToggleSelect}
              platformLimits={platformLimitsQuery.data}
              metaExtra={<span className="caps">DITOLAK</span>}
              actions={
                <button
                  type="button"
                  className="link-act"
                  disabled={anyMutationPending}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRestoreSingle(clip.id);
                  }}
                >
                  Pulihkan ke antrean tinjau
                </button>
              }
            />
          ))}
        </div>
      )}

      {totalPages > 1 ? (
        <footer className="review-footer">
          <div className="pagination-bar">
            <button
              type="button"
              className="link-act"
              disabled={page <= 1 || clipsQuery.isFetching}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Sebelumnya
            </button>
            <span className="tabular key-footnote">
              {`Halaman ${page} dari ${totalPages}`}
            </span>
            <button
              type="button"
              className="link-act"
              disabled={page >= totalPages || clipsQuery.isFetching}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Berikutnya
            </button>
          </div>
        </footer>
      ) : null}
    </AppShell>
  );
}
