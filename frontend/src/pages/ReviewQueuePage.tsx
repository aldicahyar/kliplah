import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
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
import { EditorialDropdown } from "../components/EditorialDropdown";
import { StatusNotice } from "../components/StatusNotice";
import { describeAiReport } from "../lib/aiReport";
import { useHighlightScroll, useLocateHighlightPage } from "../lib/useHighlightScroll";
import { resolveProjectSearchTitle } from "../lib/search";

const PAGE_SIZE = 20;

interface LastAction {
  clipId: string;
  type: "ready" | "reject";
}

/** Keys a focused, closed dropdown trigger needs for itself (open it, move into the menu). */
const DROPDOWN_TRIGGER_KEYS = new Set([" ", "Enter", "ArrowDown", "ArrowUp"]);

function isEditableElement(target: EventTarget | null, key = ""): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // Minor: after a pick the focus returns to the closed trigger; review shortcuts must work again from there.
  const dropdown = target.closest(".ed-dropdown");
  if (dropdown && !dropdown.classList.contains("is-open") && target.closest(".ed-dropdown-trigger")) {
    return DROPDOWN_TRIGGER_KEYS.has(key);
  }
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  return Boolean(target.closest('.ed-dropdown, [role="listbox"], .search-morph'));
}

/** Editorial review queue (`/tinjau`) for proposed clips across projects. */
export function ReviewQueuePage() {
  const [projectId, setProjectId] = useState<string>("");
  const [minScore, setMinScore] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [searchParams] = useSearchParams();
  const highlightId = searchParams.get("highlight");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [focusedClipId, setFocusedClipId] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<LastAction | null>(null);
  const [confirmRejectBelow, setConfirmRejectBelow] = useState<boolean>(false);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);
  const [hookErrorState, setHookErrorState] = useState<{ clipId: string; message: string } | null>(
    null,
  );
  const [previewClipId, setPreviewClipId] = useState<string | null>(null);
  const [playToggleSeq, setPlayToggleSeq] = useState<number>(0);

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

  const projectMap = useMemo(() => {
    const map = new Map<string, { ranges: number[][] | null; style: Record<string, unknown> }>();
    for (const p of projectsQuery.data ?? []) {
      map.set(p.id, {
        ranges: (p.ranges as number[][] | null | undefined) ?? null,
        style: (p.style as Record<string, unknown> | undefined) ?? {},
      });
    }
    return map;
  }, [projectsQuery.data]);

  // V2 P-14/P-20: projects of the clips on screen whose AI moment search was partial or failed
  const aiNotices = useMemo(() => {
    const shown = new Set(items.map((c) => c.project_id).filter(Boolean));
    const out: string[] = [];
    for (const p of projectsQuery.data ?? []) {
      if (!shown.has(p.id)) continue;
      const notice = describeAiReport((p as { ai_report?: Record<string, unknown> | null }).ai_report);
      if (notice) out.push(`${resolveProjectSearchTitle(p)}: ${notice.message}`);
    }
    return out;
  }, [items, projectsQuery.data]);

  const highlightQueryParams = useMemo(
    () => ({
      status: "proposed",
      project_id: projectId || null,
      min_score: minScore > 0 ? minScore : null,
      sort: "score_desc",
    }),
    [minScore, projectId],
  );
  useLocateHighlightPage({
    highlightId,
    items,
    page,
    pageSize: PAGE_SIZE,
    total,
    isLoading: clipsQuery.isLoading,
    queryParams: highlightQueryParams,
    setPage,
  });
  useHighlightScroll("clip", highlightId, items);

  useEffect(() => {
    if (highlightId) {
      setFocusedClipId(null);
    }
  }, [highlightId]);

  // Keep focusedClipId aligned with current page items
  const resolvedFocusedId = useMemo(() => {
    if (items.length === 0) return null;
    if (focusedClipId && items.some((c) => c.id === focusedClipId)) {
      return focusedClipId;
    }
    if (highlightId && items.some((c) => c.id === highlightId)) {
      return highlightId;
    }
    return items[0].id;
  }, [focusedClipId, highlightId, items]);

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
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target, event.key)) return;
      if (document.querySelector('[role="listbox"], .search-morph.is-open')) return;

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
        return;
      }

      if ((event.code === "Space" || event.key === " ") && resolvedFocusedId) {
        const el = event.target instanceof HTMLElement ? event.target : null;
        const onActivePreviewButton =
          previewClipId === resolvedFocusedId &&
          el?.closest(".clip-thumb-trigger, .clip-source-controls button") !== null;
        if (el?.closest("button, a, [role='button'], summary") && !onActivePreviewButton) {
          return;
        }
        event.preventDefault();
        if (previewClipId === resolvedFocusedId) {
          setPlayToggleSeq((n) => n + 1);
        } else {
          setPreviewClipId(resolvedFocusedId);
          setPlayToggleSeq(0);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, resolvedFocusedId, lastAction, previewClipId, handleReady, handleReject, handleUndo]);

  const activeError =
    clipsQuery.error?.message ||
    readyMutation.error?.message ||
    rejectMutation.error?.message ||
    restoreMutation.error?.message ||
    bulkMutation.error?.message ||
    rejectBelowMutation.error?.message ||
    null; // hook errors are shown in their clip card only (Minor: no duplicate alert)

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

      {aiNotices.length > 0 ? (
        <StatusNotice
          role="status"
          title="ANALISIS AI TIDAK LENGKAP"
          message="Ulangi bagian yang gagal atau cari momen ulang dari halaman Project."
          items={aiNotices}
        />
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
          {items.map((clip, index) => {
            const projMeta = clip.project_id ? projectMap.get(clip.project_id) : undefined;
            return (
              <ClipEntry
                key={clip.id}
                variant={index === 0 ? "lead" : "compact"}
                clip={clip}
                selected={selectedIds.includes(clip.id)}
                onToggleSelect={handleToggleSelect}
                focused={clip.id === resolvedFocusedId}
                highlighted={highlightId === clip.id}
                onFocus={setFocusedClipId}
                hookDisabled={hookMutation.isPending}
                hookError={hookErrorState?.clipId === clip.id ? hookErrorState.message : null}
                previewEnabled
                projectRanges={projMeta?.ranges ?? null}
                projectStyle={projMeta?.style ?? null}
                isPreviewOpen={previewClipId === clip.id}
                playToggleSeq={previewClipId === clip.id ? playToggleSeq : 0}
                onTogglePreview={(clipId) => {
                  setPreviewClipId((prev) => (prev === clipId ? null : clipId));
                  setPlayToggleSeq(0);
                }}
                platformLimits={platformLimitsQuery.data}
                onHookChange={(clipId, hookText) => {
                  setHookErrorState(null);
                  hookMutation.mutate(
                    { clipId, hookText },
                    {
                      onError: (err) => {
                        setHookErrorState({
                          clipId,
                          message: err instanceof Error ? err.message : "Gagal menyimpan pilihan hook.",
                        });
                      },
                    },
                  );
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
            );
          })}
        </div>
      )}

      <footer className="review-footer">
        <p className="key-footnote">J/K pindah · Spasi putar/jeda · A setuju · X tolak · Z batalkan</p>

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
