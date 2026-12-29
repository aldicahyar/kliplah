import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  materialsPollInterval,
  useBulkClips,
  useClips,
  useReadyClip,
  useRejectBelow,
  useRejectClip,
  useRestoreClip,
  useUpdateClipCaptions,
  useUpdateClipHook,
  type ClipCrossItem,
  type PlatformName,
} from "../api/clips";
import { useProjects } from "../api/projects";
import { usePlatformLimits } from "../api/system";
import { AppShell } from "../components/AppShell";
import { BulkActionBar } from "../components/BulkActionBar";
import { ClipGroupList } from "../components/clipGroup/ClipGroupList";
import { ClipRow } from "../components/clipGroup/ClipRow";
import { ElsewhereLinks } from "../components/clipGroup/ElsewhereLinks";
import { VersionDeleteButton } from "../components/clipGroup/VersionDeleteButton";
import { canReject, isVersion, splitRejectable } from "../lib/clipGroups";
import { emptyListNotice } from "../lib/pendingVersion";
import { useClampPage } from "../lib/useClampPage";
import { LoadingRule } from "../components/LoadingRule";
import type { PlayerCommand } from "../components/ClipSourcePlayer";
import { EditorialDropdown } from "../components/EditorialDropdown";
import { MaterialsStatusRow } from "../components/MaterialsStatusRow";
import { ShortcutHelp } from "../components/ShortcutHelp";
import { StatusNotice } from "../components/StatusNotice";
import type { CaptionLanguages } from "../editor/captionLanguage";
import { describeAiReport } from "../lib/aiReport";
import type { TranscriptSentence } from "../lib/clipPreview";
import { clipDurationSec, type TrimEdge, type TrimStep } from "../lib/clipTrim";
import { reviewFootnote } from "../lib/reviewShortcuts";
import { resolveProjectSearchTitle } from "../lib/search";
import { useClipTrim } from "../lib/useClipTrim";
import { useHighlightScroll, useLocateHighlightPage } from "../lib/useHighlightScroll";
import { useNotice } from "../components/notice/NoticeProvider";
import { latestFailure } from "../lib/latestFailure";
import { useReviewNotice } from "../lib/useReviewNotice";
import { useReviewUndo, type ReviewDecision } from "../lib/useReviewUndo";
import { useVersionDisclosure } from "../lib/useVersionDisclosure";
import { nextFocusAfter } from "../lib/versionDisclosure";

const PAGE_SIZE = 20;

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
  const [confirmRejectBelow, setConfirmRejectBelow] = useState<boolean>(false);
  const { pushNotice } = useNotice();
  const [partialBulkError, setPartialBulkError] = useState<string | null>(null);
  const [hookErrorState, setHookErrorState] = useState<{ clipId: string; message: string } | null>(
    null,
  );
  const [previewClipId, setPreviewClipId] = useState<string | null>(null);
  const [editingHookClipId, setEditingHookClipId] = useState<string | null>(null);
  const [openCaptionsIds, setOpenCaptionsIds] = useState<Record<string, boolean>>({});
  const [captionErrorState, setCaptionErrorState] = useState<{ clipId: string; message: string } | null>(
    null,
  );
  const [playerCommand, setPlayerCommand] = useState<PlayerCommand | null>(null);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState<boolean>(false);
  const shouldScrollOnFocusRef = useRef(false);

  const reducedMotion =
    typeof window !== "undefined"
      ? (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
      : false;

  const projectsQuery = useProjects({ refetchInterval: false });
  const platformLimitsQuery = usePlatformLimits();
  const clipsQuery = useClips(
    {
      status: "proposed",
      project_id: projectId || null,
      min_score: minScore > 0 ? minScore : null,
      sort: "score_desc",
      page,
      page_size: PAGE_SIZE,
      grouped: true,
    },
    {
      refetchInterval: (data) => materialsPollInterval(data?.items ?? [], false),
    },
  );

  const readyMutation = useReadyClip();
  const rejectMutation = useRejectClip();
  const restoreMutation = useRestoreClip();
  const bulkMutation = useBulkClips();
  const rejectBelowMutation = useRejectBelow();
  const hookMutation = useUpdateClipHook();
  const captionsMutation = useUpdateClipCaptions();
  const trim = useClipTrim();

  const items = clipsQuery.data?.items ?? [];
  const total = clipsQuery.data?.total ?? 0;
  const serverTotalPages = clipsQuery.data?.total_pages;
  const totalPages = Math.max(1, serverTotalPages ?? 1);
  useClampPage(page, serverTotalPages, setPage);
  const { refetch: refetchClips } = clipsQuery;

  const sendDecision = useCallback(
    async (kind: ReviewDecision, ids: string[]): Promise<string[]> => {
      if (ids.length === 1) {
        if (kind === "ready") {
          await readyMutation.mutateAsync(ids[0]);
        } else {
          await rejectMutation.mutateAsync(ids[0]);
        }
        return [ids[0]];
      }
      const res = await bulkMutation.mutateAsync({ ids, action: kind });
      return res.ok;
    },
    [readyMutation, rejectMutation, bulkMutation],
  );

  const restoreDecision = useCallback(
    async (ids: string[], isBulk?: boolean): Promise<void> => {
      if (!isBulk && ids.length === 1) {
        await restoreMutation.mutateAsync(ids[0]);
        return;
      }
      const res = await bulkMutation.mutateAsync({ ids, action: "restore" });
      // The bulk endpoint succeeds even when some clips could not be restored.
      const failed = Object.keys(res.errors ?? {}).length;
      if (failed > 0) setPartialBulkError(`${failed} klip gagal dipulihkan.`);
    },
    [restoreMutation, bulkMutation],
  );

  const { visibleItems, leavingIds, decide, last, expireLast, undo } = useReviewUndo({
    items,
    send: sendDecision,
    restore: restoreDecision,
    reducedMotion,
  });

  const activeItems = useMemo(
    () => visibleItems.filter((c) => !leavingIds.has(c.id)),
    [visibleItems, leavingIds],
  );

  const versionDisclosure = useVersionDisclosure(activeItems, highlightId);
  const { shownItems, focusTarget } = versionDisclosure;

  // Closed versions stay counted; a version that was deleted must not (undo selects it again).
  const selectedClips = useMemo(() => {
    const selected = new Set(selectedIds);
    return activeItems.filter((c) => selected.has(c.id));
  }, [activeItems, selectedIds]);

  const projectMap = useMemo(() => {
    const map = new Map<
      string,
      {
        ranges: number[][] | null;
        style: Record<string, unknown>;
        languages: CaptionLanguages;
        duration_sec: number | null;
        min_clip_sec: number | null;
        max_clip_sec: number | null;
      }
    >();
    for (const p of projectsQuery.data ?? []) {
      map.set(p.id, {
        ranges: (p.ranges as number[][] | null | undefined) ?? null,
        style: (p.style as Record<string, unknown> | undefined) ?? {},
        languages: { source: p.source_language, target: p.target_language },
        duration_sec: typeof p.duration_sec === "number" ? p.duration_sec : null,
        min_clip_sec: typeof p.min_clip_sec === "number" ? p.min_clip_sec : null,
        max_clip_sec: typeof p.max_clip_sec === "number" ? p.max_clip_sec : null,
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
      grouped: true,
    }),
    [minScore, projectId],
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

  useEffect(() => {
    if (highlightId) {
      setFocusedClipId(null);
    }
  }, [highlightId]);

  // Keep focusedClipId aligned with non-leaving items
  const resolvedFocusedId = useMemo(() => {
    if (activeItems.length === 0) return null;
    if (focusedClipId && activeItems.some((c) => c.id === focusedClipId)) {
      return focusTarget(focusedClipId);
    }
    if (highlightId && activeItems.some((c) => c.id === highlightId)) {
      return focusTarget(highlightId);
    }
    return focusTarget(activeItems[0].id);
  }, [focusedClipId, highlightId, activeItems, focusTarget]);

  // Scroll focused entry into view when focus moves via keyboard, decision, or undo
  useEffect(() => {
    if (!shouldScrollOnFocusRef.current || !resolvedFocusedId) return;
    shouldScrollOnFocusRef.current = false;
    const el = document.getElementById(`clip-${resolvedFocusedId}`);
    el?.scrollIntoView?.({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [resolvedFocusedId, reducedMotion]);

  // Close old preview whenever focus moves to a different clip
  useEffect(() => {
    if (previewClipId && resolvedFocusedId !== previewClipId) {
      setPreviewClipId(null);
      setPlayerCommand(null);
    }
  }, [resolvedFocusedId, previewClipId]);

  const handleToggleSelect = useCallback((clipId: string) => {
    setSelectedIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId],
    );
  }, []);

  const handleDecide = useCallback(
    async (kind: ReviewDecision, rawClips: ClipCrossItem[]) => {
      if (rawClips.length === 0) return;
      let targetClips = rawClips;
      let note: string | undefined;
      if (kind === "reject") {
        const split = splitRejectable(rawClips);
        if (split.blockedMessage !== null) {
          pushNotice({ message: split.blockedMessage, icon: "info" });
          return;
        }
        targetClips = split.targets;
        note = split.note;
      }
      setPartialBulkError(null);

      try {
        await Promise.all(targetClips.map((c) => trim.flush(c.id)));
      } catch {
        return;
      }

      const targetIds = new Set(targetClips.map((c) => c.id));
      if (targetClips.length === 1) {
        const nextFocus = nextFocusAfter(targetClips[0], activeItems, shownItems);
        if (nextFocus) {
          shouldScrollOnFocusRef.current = true;
          setFocusedClipId(nextFocus);
        }
      } else if (resolvedFocusedId && targetIds.has(resolvedFocusedId)) {
        const nextFocus = activeItems.find((c) => !targetIds.has(c.id))?.id ?? null;
        if (nextFocus) {
          shouldScrollOnFocusRef.current = true;
          setFocusedClipId(nextFocus);
        }
      }

      if (previewClipId && targetIds.has(previewClipId)) {
        setPreviewClipId(null);
        setPlayerCommand(null);
      }

      const res = await decide(kind, targetClips, note);
      if (res.ok.length > 0) {
        const okSet = new Set(res.ok);
        setSelectedIds((prev) => prev.filter((id) => !okSet.has(id)));
      }
      if (res.failed.length > 0) {
        shouldScrollOnFocusRef.current = true;
        setFocusedClipId(res.failed[0]);
        if (targetClips.length > 1) {
          setPartialBulkError(`${res.failed.length} klip gagal diproses.`);
        }
      }
    },
    [activeItems, shownItems, resolvedFocusedId, previewClipId, decide, trim, pushNotice],
  );

  const handleUndo = useCallback(async () => {
    setPartialBulkError(null);
    try {
      const restored = await undo();
      if (restored && restored.length > 0) {
        shouldScrollOnFocusRef.current = true;
        setFocusedClipId(restored[0]);
      }
    } catch {
      // The message shows through restoreMutation.error / bulkMutation.error; show what the server has.
      void refetchClips();
    }
  }, [undo, refetchClips]);

  useReviewNotice({ last, onUndo: () => void handleUndo(), onExpire: expireLast });

  const handleBulkDecision = (kind: ReviewDecision) => {
    if (selectedClips.length === 0) return;
    void handleDecide(kind, selectedClips);
  };

  const handleConfirmRejectBelow = () => {
    setPartialBulkError(null);
    rejectBelowMutation.mutate(
      { minScore, projectId: projectId || null },
      {
        onSuccess: (res) => {
          setConfirmRejectBelow(false);
          setSelectedIds([]);
          pushNotice({
            message: `${res.rejected_count} klip di bawah skor ${minScore} ditolak.${res.skipped_count > 0 ? ` ${res.skipped_count} dilewati karena punya versi.` : ""}`,
          });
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

      if (event.key === "?") {
        event.preventDefault();
        setShortcutHelpOpen((v) => !v);
        return;
      }

      if (shortcutHelpOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          setShortcutHelpOpen(false);
        }
        return;
      }

      if (event.key === "Escape") {
        if (selectedClips.length > 0) {
          event.preventDefault();
          setSelectedIds([]);
        }
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "j" || event.key === "ArrowDown") {
        if (shownItems.length === 0) return;
        event.preventDefault();
        const idx = shownItems.findIndex((c) => c.id === resolvedFocusedId);
        const nextIdx = idx < 0 ? 0 : Math.min(shownItems.length - 1, idx + 1);
        shouldScrollOnFocusRef.current = true;
        setFocusedClipId(shownItems[nextIdx].id);
        return;
      }

      if (key === "k" || event.key === "ArrowUp") {
        if (shownItems.length === 0) return;
        event.preventDefault();
        const idx = shownItems.findIndex((c) => c.id === resolvedFocusedId);
        const prevIdx = idx <= 0 ? 0 : idx - 1;
        shouldScrollOnFocusRef.current = true;
        setFocusedClipId(shownItems[prevIdx].id);
        return;
      }

      if (key === "a" && resolvedFocusedId) {
        const clip = activeItems.find((c) => c.id === resolvedFocusedId);
        if (!clip) return;
        event.preventDefault();
        void handleDecide("ready", [clip]);
        return;
      }

      if (key === "x" && resolvedFocusedId) {
        const clip = activeItems.find((c) => c.id === resolvedFocusedId);
        if (!clip) return;
        event.preventDefault();
        void handleDecide("reject", [clip]);
        return;
      }

      if (key === "z" && last) {
        event.preventDefault();
        void handleUndo();
        return;
      }

      if (
        (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
        resolvedFocusedId &&
        previewClipId === resolvedFocusedId
      ) {
        event.preventDefault();
        setPlayerCommand((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          kind: "seekBy",
          deltaSec: event.key === "ArrowRight" ? 5 : -5,
        }));
        return;
      }

      if (key === "h" && resolvedFocusedId) {
        event.preventDefault();
        setEditingHookClipId(resolvedFocusedId);
        return;
      }

      if (key === "c" && resolvedFocusedId) {
        event.preventDefault();
        setOpenCaptionsIds((prev) => ({
          ...prev,
          [resolvedFocusedId]: !prev[resolvedFocusedId],
        }));
        return;
      }

      if (key === "l" && resolvedFocusedId && previewClipId === resolvedFocusedId) {
        event.preventDefault();
        setPlayerCommand((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          kind: "toggleLoop",
        }));
        return;
      }

      if ((event.code === "Space" || event.key === " ") && resolvedFocusedId) {
        const el = event.target instanceof HTMLElement ? event.target : null;
        const onActivePreviewButton =
          previewClipId === resolvedFocusedId &&
          el?.closest(".clip-thumb-trigger, .clip-source-play") !== null;
        if (el?.closest("button, a, [role='button'], summary") && !onActivePreviewButton) {
          return;
        }
        event.preventDefault();
        if (previewClipId === resolvedFocusedId) {
          setPlayerCommand((prev) => ({ seq: (prev?.seq ?? 0) + 1, kind: "toggle" }));
        } else {
          setPreviewClipId(resolvedFocusedId);
          setPlayerCommand(null);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeItems,
    shownItems,
    resolvedFocusedId,
    last,
    previewClipId,
    shortcutHelpOpen,
    selectedClips.length,
    handleDecide,
    handleUndo,
  ]);

  const activeError =
    partialBulkError ||
    clipsQuery.error?.message ||
    latestFailure([ // hook errors are shown in their clip card only (Minor: no duplicate alert)
      { message: readyMutation.error?.message, at: readyMutation.submittedAt },
      { message: rejectMutation.error?.message, at: rejectMutation.submittedAt },
      { message: restoreMutation.error?.message, at: restoreMutation.submittedAt },
      { message: bulkMutation.error?.message, at: bulkMutation.submittedAt },
      { message: rejectBelowMutation.error?.message, at: rejectBelowMutation.submittedAt },
    ]);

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
      </header>

      <ShortcutHelp open={shortcutHelpOpen} onClose={() => setShortcutHelpOpen(false)} />

      {activeError ? (
        <StatusNotice role="alert" title="GAGAL MEMPROSES ANTREAN" message={activeError} />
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
        <LoadingRule label="Memuat antrean tinjau" />
      ) : visibleItems.length === 0 ? (
        <StatusNotice
          role="status"
          {...emptyListNotice(total - (items.length - visibleItems.length), {
            title: "ANTREAN KOSONG",
            message: "Belum ada klip menunggu tinjauan untuk penyaringan ini.",
          })}
        />
      ) : (
        <ClipGroupList
          items={visibleItems}
          selectedIds={selectedIds}
          disclosure={versionDisclosure}
          renderRow={(slot, index) => {
            const clip = slot.row.clip;
            const projMeta = clip.project_id ? projectMap.get(clip.project_id) : undefined;
            const isLeaving = leavingIds.has(clip.id);
            const expanded = previewClipId === clip.id || editingHookClipId === clip.id || Boolean(openCaptionsIds[clip.id]);
            return (
              <ClipRow
                key={clip.id}
                {...slot}
                expanded={expanded}
                variant={index === 0 ? "lead" : "compact"}
                clip={clip}
                selected={selectedIds.includes(clip.id)}
                onToggleSelect={handleToggleSelect}
                focused={clip.id === resolvedFocusedId}
                highlighted={highlightId === clip.id}
                leaving={isLeaving}
                onFocus={(id) => {
                  shouldScrollOnFocusRef.current = false;
                  setFocusedClipId(id);
                }}
                hookDisabled={hookMutation.isPending && hookMutation.variables?.clipId === clip.id}
                hookError={hookErrorState?.clipId === clip.id ? hookErrorState.message : null}
                hookEditing={editingHookClipId === clip.id}
                onStartHookEdit={(id) => {
                  shouldScrollOnFocusRef.current = false;
                  setFocusedClipId(id);
                  setEditingHookClipId(id);
                }}
                onCancelHookEdit={() => setEditingHookClipId(null)}
                captionsOpen={Boolean(openCaptionsIds[clip.id])}
                onToggleCaptions={(id) => {
                  shouldScrollOnFocusRef.current = false;
                  setFocusedClipId(id);
                  setOpenCaptionsIds((prev) => ({ ...prev, [id]: !prev[id] }));
                }}
                captionError={captionErrorState?.clipId === clip.id ? captionErrorState.message : null}
                onCaptionSave={(id, platform: PlatformName, field, value) => {
                  setCaptionErrorState(null);
                  captionsMutation.mutate(
                    {
                      clipId: id,
                      captions: { [platform]: { [field]: value } },
                    },
                    {
                      onError: (err) => {
                        setCaptionErrorState({
                          clipId: id,
                          message: err instanceof Error ? err.message : "Gagal menyimpan caption.",
                        });
                      },
                    },
                  );
                }}
                previewEnabled
                projectRanges={projMeta?.ranges ?? null}
                projectStyle={projMeta?.style ?? null}
                projectLanguages={projMeta?.languages ?? null}
                isPreviewOpen={previewClipId === clip.id}
                playerCommand={previewClipId === clip.id ? playerCommand : null}
                onTogglePreview={(id) => {
                  shouldScrollOnFocusRef.current = false;
                  setFocusedClipId(id);
                  setPreviewClipId((prev) => (prev === id ? null : id));
                  setPlayerCommand(null);
                }}
                platformLimits={platformLimitsQuery.data}
                trimPieces={trim.piecesFor(clip)}
                projectDurationSec={projMeta?.duration_sec ?? null}
                projectMinClipSec={projMeta?.min_clip_sec ?? null}
                projectMaxClipSec={projMeta?.max_clip_sec ?? null}
                canTrimReset={trim.isDirty(clip)}
                trimError={trim.error(clip.id)}
                onTrimNudge={(
                  targetClip: ClipCrossItem,
                  edge: TrimEdge,
                  step: TrimStep,
                  sentences: TranscriptSentence[],
                  durationSec: number | null,
                ) => {
                  const nextPieces = trim.nudge(targetClip, edge, step, sentences, durationSec);
                  if (!nextPieces) return;
                  const atSec =
                    edge === "start" ? 0 : Math.max(0, clipDurationSec(nextPieces) - 3);
                  setPlayerCommand((prev) => ({
                    seq: (prev?.seq ?? 0) + 1,
                    kind: "playFrom",
                    atSec,
                  }));
                }}
                onTrimReset={(targetClip: ClipCrossItem) => {
                  if (!trim.reset(targetClip)) return;
                  setPlayerCommand((prev) => ({
                    seq: (prev?.seq ?? 0) + 1,
                    kind: "playFrom",
                    atSec: 0,
                  }));
                }}
                onHookChange={(id, hookText) => {
                  setHookErrorState(null);
                  hookMutation.mutate(
                    { clipId: id, hookText },
                    {
                      onError: (err) => {
                        setHookErrorState({
                          clipId: id,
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
                      disabled={isLeaving}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDecide("ready", [clip]);
                      }}
                    >
                      Setuju ke siap render
                    </button>
                    {canReject(clip) ? (
                      <button type="button" className="link-act is-sub" disabled={isLeaving}
                        onClick={(e) => { e.stopPropagation(); void handleDecide("reject", [clip]); }}>
                        Tolak
                      </button>
                    ) : null}
                    {!canReject(clip) && isVersion(clip) ? <VersionDeleteButton clip={clip} disabled={isLeaving} /> : null}
                    {!canReject(clip) && !isVersion(clip) ? <ElsewhereLinks clip={clip} items={visibleItems} /> : null}
                  </>
                }
                footerExtra={<MaterialsStatusRow clip={clip} />}
              />
            );
          }}
        />
      )}

      {selectedClips.length > 0 ? (
        <div className="review-dock">
          <BulkActionBar
            count={selectedClips.length}
            pending={bulkMutation.isPending}
            onReady={() => handleBulkDecision("ready")}
            onReject={() => handleBulkDecision("reject")}
            onClear={() => setSelectedIds([])}
          />
        </div>
      ) : null}

      <footer className="review-footer">
        <p className="key-footnote">{reviewFootnote()}</p>

        {totalPages > 1 ? (
          <div className="pagination-bar">
            <button
              type="button"
              className="link-act"
              disabled={page <= 1 || clipsQuery.isFetching}
              onClick={() => {
                setSelectedIds([]);
                setPage((p) => Math.max(1, p - 1));
              }}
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
              onClick={() => {
                setSelectedIds([]);
                setPage((p) => Math.min(totalPages, p + 1));
              }}
            >
              Berikutnya
            </button>
          </div>
        ) : null}
      </footer>
    </AppShell>
  );
}
