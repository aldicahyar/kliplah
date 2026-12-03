import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useBulkClips,
  useClips,
  useReadyClip,
  useRejectBelow,
  useRejectClip,
  useRestoreClip,
  useUpdateClipHook,
} from "../api/clips";
import { useProjects } from "../api/projects";
import { usePlatformLimits } from "../api/system";
import { AppShell } from "../components/AppShell";
import { ClipEntry } from "../components/ClipEntry";
import { StatusNotice } from "../components/StatusNotice";

const PAGE_SIZE = 20;

interface LastAction {
  clipId: string;
  type: "ready" | "reject";
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return true;
  }
  return target.isContentEditable;
}

/** Editorial review queue (`/tinjau`) for proposed clips across projects. */
export function ReviewQueuePage() {
  const [projectId, setProjectId] = useState<string>("");
  const [minScore, setMinScore] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [focusedClipId, setFocusedClipId] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<LastAction | null>(null);
  const [confirmRejectBelow, setConfirmRejectBelow] = useState<boolean>(false);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  const projectsQuery = useProjects({ refetchInterval: false });
  const platformLimitsQuery = usePlatformLimits();
  const clipsQuery = useClips({
    status: "proposed",
    project_id: projectId || null,
    min_score: minScore > 0 ? minScore : null,
    sort: "score_desc",
    page,
    page_size: PAGE_SIZE,
  });

  const readyMutation = useReadyClip();
  const rejectMutation = useRejectClip();
  const restoreMutation = useRestoreClip();
  const bulkMutation = useBulkClips();
  const rejectBelowMutation = useRejectBelow();
  const hookMutation = useUpdateClipHook();

  const items = clipsQuery.data?.items ?? [];
  const total = clipsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Keep focusedClipId aligned with current page items
  const resolvedFocusedId = useMemo(() => {
    if (items.length === 0) return null;
    if (focusedClipId && items.some((c) => c.id === focusedClipId)) {
      return focusedClipId;
    }
    return items[0].id;
  }, [items, focusedClipId]);

  const handleToggleSelect = useCallback((clipId: string) => {
    setSelectedIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId],
    );
  }, []);

  const handleReady = useCallback(
    (clipId: string) => {
      setFeedbackNotice(null);
      readyMutation.mutate(clipId, {
        onSuccess: () => {
          setLastAction({ clipId, type: "ready" });
          setSelectedIds((prev) => prev.filter((id) => id !== clipId));
        },
      });
    },
    [readyMutation],
  );

  const handleReject = useCallback(
    (clipId: string) => {
      setFeedbackNotice(null);
      rejectMutation.mutate(clipId, {
        onSuccess: () => {
          setLastAction({ clipId, type: "reject" });
          setSelectedIds((prev) => prev.filter((id) => id !== clipId));
        },
      });
    },
    [rejectMutation],
  );

  const handleUndo = useCallback(() => {
    if (!lastAction) return;
    setFeedbackNotice(null);
    const targetId = lastAction.clipId;
    restoreMutation.mutate(targetId, {
      onSuccess: () => {
        setLastAction(null);
        setFocusedClipId(targetId);
      },
    });
  }, [lastAction, restoreMutation]);

  const handleBulkReady = () => {
    if (selectedIds.length === 0) return;
    setFeedbackNotice(null);
    bulkMutation.mutate(
      { ids: selectedIds, action: "ready" },
      {
        onSuccess: (res) => {
          setSelectedIds([]);
          setFeedbackNotice(`${res.ok.length} klip disetujui ke daftar siap render.`);
        },
      },
    );
  };

  const handleConfirmRejectBelow = () => {
    setFeedbackNotice(null);
    rejectBelowMutation.mutate(
      { minScore, projectId: projectId || null },
      {
        onSuccess: (res) => {
          setConfirmRejectBelow(false);
          setSelectedIds([]);
          setFeedbackNotice(`${res.rejected_count} klip di bawah skor ${minScore} ditolak.`);
        },
      },
    );
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;

      const key = event.key.toLowerCase();
      if (key === "j" || event.key === "ArrowDown") {
        if (items.length === 0) return;
        event.preventDefault();
        const idx = items.findIndex((c) => c.id === resolvedFocusedId);
        const nextIdx = idx < 0 ? 0 : Math.min(items.length - 1, idx + 1);
        setFocusedClipId(items[nextIdx].id);
        return;
      }

      if (key === "k" || event.key === "ArrowUp") {
        if (items.length === 0) return;
        event.preventDefault();
        const idx = items.findIndex((c) => c.id === resolvedFocusedId);
        const prevIdx = idx <= 0 ? 0 : idx - 1;
        setFocusedClipId(items[prevIdx].id);
        return;
      }

      if (key === "a" && resolvedFocusedId) {
        event.preventDefault();
        handleReady(resolvedFocusedId);
        return;
      }

      if (key === "x" && resolvedFocusedId) {
        event.preventDefault();
        handleReject(resolvedFocusedId);
        return;
      }

      if (key === "z" && lastAction) {
        event.preventDefault();
        handleUndo();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, resolvedFocusedId, lastAction, handleReady, handleReject, handleUndo]);

  const activeError =
    clipsQuery.error?.message ||
    readyMutation.error?.message ||
    rejectMutation.error?.message ||
    restoreMutation.error?.message ||
    bulkMutation.error?.message ||
    rejectBelowMutation.error?.message ||
    hookMutation.error?.message ||
    null;

  const sidebarExtra = (
    <div className="filter-rail">
      <div className="rail-field">
        <label htmlFor="filter-project" className="caps">
          Project
        </label>
        <select
          id="filter-project"
          className="rail-select"
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setPage(1);
            setSelectedIds([]);
          }}
        >
          <option value="">Semua project</option>
          {(projectsQuery.data ?? []).map((proj) => (
            <option key={proj.id} value={proj.id}>
              {proj.title}
            </option>
          ))}
        </select>
      </div>

      <div className="rail-field">
        <label htmlFor="filter-min-score" className="caps">
          Skor minimum ({minScore})
        </label>
        <input
          id="filter-min-score"
          type="range"
          min={0}
          max={100}
          step={1}
          value={minScore}
          onChange={(e) => {
            setMinScore(Number(e.target.value));
            setPage(1);
            setConfirmRejectBelow(false);
          }}
        />
      </div>

      <div className="rail-reject-below">
        {!confirmRejectBelow ? (
          <button
            type="button"
            className="rail-link-act"
            onClick={() => setConfirmRejectBelow(true)}
            disabled={rejectBelowMutation.isPending}
          >
            {`Tolak semua di bawah skor ${minScore}`}
          </button>
        ) : (
          <div className="rail-confirm-box" role="region" aria-label="Konfirmasi tolak massal">
            <p>
              {`Tolak semua klip usulan dengan skor di bawah ${minScore}${projectId ? " pada project ini" : ""}?`}
            </p>
            <div className="rail-confirm-actions">
              <button
                type="button"
                className="rail-link-act"
                onClick={handleConfirmRejectBelow}
                disabled={rejectBelowMutation.isPending}
              >
                Ya, tolak semua
              </button>
              <button
                type="button"
                className="rail-link"
                onClick={() => setConfirmRejectBelow(false)}
                disabled={rejectBelowMutation.isPending}
              >
                Batal
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <AppShell
      summary="Kurasi klip usulan lintas project. Pilih hook terbaik, lalu setujui ke daftar siap render."
      sidebarExtra={sidebarExtra}
    >
      <header className="section-head">
        <div>
          <h1>Antrean tinjau</h1>
          <p className="section-deck">
            {clipsQuery.isLoading
              ? "Menyiapkan daftar klip usulan."
              : `${total} klip menunggu keputusan.`}
          </p>
        </div>

        <div className="review-toolbar">
          <button
            type="button"
            className="btn-signal"
            disabled={selectedIds.length === 0 || bulkMutation.isPending}
            onClick={handleBulkReady}
          >
            Setuju terpilih
          </button>
        </div>
      </header>

      {activeError ? (
        <StatusNotice role="alert" title="GAGAL MEMPROSES ANTREAN" message={activeError} />
      ) : null}

      {feedbackNotice ? (
        <StatusNotice role="status" title="PEMBARUAN ANTREAN" message={feedbackNotice} />
      ) : null}

      {clipsQuery.isLoading ? (
        <p className="standfirst">Memuat antrean tinjau...</p>
      ) : items.length === 0 ? (
        <StatusNotice
          role="status"
          title="ANTREAN KOSONG"
          message="Belum ada klip menunggu tinjauan untuk penyaringan ini."
        />
      ) : (
        <div className="clip-list">
          {items.map((clip, index) => (
            <ClipEntry
              key={clip.id}
              variant={index === 0 ? "lead" : "compact"}
              clip={clip}
              selected={selectedIds.includes(clip.id)}
              onToggleSelect={handleToggleSelect}
              focused={clip.id === resolvedFocusedId}
              onFocus={setFocusedClipId}
              hookDisabled={hookMutation.isPending}
              platformLimits={platformLimitsQuery.data}
              onHookChange={(clipId, hookText) => {
                hookMutation.mutate({ clipId, hookText });
              }}
              actions={
                <>
                  <button
                    type="button"
                    className="link-act"
                    disabled={readyMutation.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleReady(clip.id);
                    }}
                  >
                    Setuju ke siap render
                  </button>
                  <button
                    type="button"
                    className="link-act is-sub"
                    disabled={rejectMutation.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleReject(clip.id);
                    }}
                  >
                    Tolak
                  </button>
                </>
              }
            />
          ))}
        </div>
      )}

      <footer className="review-footer">
        <p className="key-footnote">J/K pindah · A setuju · X tolak · Z batalkan</p>

        {total > PAGE_SIZE ? (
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
        ) : null}
      </footer>
    </AppShell>
  );
}
