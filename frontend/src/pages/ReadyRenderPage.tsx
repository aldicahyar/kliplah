import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  materialsPollInterval,
  useBulkClips,
  useClips,
  useReadyClip,
  useRejectClip,
  useRenderClip,
  useRestoreClip,
  type ClipCrossItem,
} from "../api/clips";
import {
  usePauseRenderQueue,
  usePlatformLimits,
  useRenderQueue,
  useResumeRenderQueue,
  type RenderQueueStatus,
} from "../api/system";
import { AppShell } from "../components/AppShell";
import { ClipGroupList } from "../components/clipGroup/ClipGroupList";
import { ClipRow } from "../components/clipGroup/ClipRow";
import { CoverDownloadButton } from "../components/CoverDownloadButton";
import { ElsewhereLinks } from "../components/clipGroup/ElsewhereLinks";
import { RenderTickedRatiosButton } from "../components/clipGroup/RenderTickedRatiosButton";
import { VersionDeleteButton } from "../components/clipGroup/VersionDeleteButton";
import { canReject, isVersion } from "../lib/clipGroups";
import { emptyListNotice } from "../lib/pendingVersion";
import { useClampPage } from "../lib/useClampPage";
import { ConfirmBar } from "../components/ConfirmBar";
import { MaterialsStatusRow } from "../components/MaterialsStatusRow";
import { useNotice } from "../components/notice/NoticeProvider";
import { StatusNotice } from "../components/StatusNotice";
import { useHighlightScroll, useLocateHighlightPage } from "../lib/useHighlightScroll";
import { latestFailure } from "../lib/latestFailure";
import { useOwnedNotice } from "../lib/useOwnedNotice";
import { useVersionDisclosure } from "../lib/useVersionDisclosure";

const PAGE_SIZE = 20;
const HEAVY_BATCH_THRESHOLD = 10;
const DEFAULT_FALLBACK_MIN_SEC = 14;
const DEFAULT_FALLBACK_MAX_SEC = 70;

function formatDurationEstimate(totalSeconds: number): string {
  const rounded = Math.max(0, Math.round(totalSeconds));
  if (rounded < 60) {
    return `${rounded} detik`;
  }
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return seconds > 0 ? `${minutes} menit ${seconds} detik` : `${minutes} menit`;
}

export function formatRenderEstimate(
  count: number,
  renderQueue?: RenderQueueStatus | null,
): string {
  if (count <= 0) {
    return "0 detik";
  }

  const hasHistorical =
    renderQueue != null &&
    renderQueue.sample_count > 0 &&
    typeof renderQueue.avg_render_sec === "number" &&
    Number.isFinite(renderQueue.avg_render_sec) &&
    renderQueue.avg_render_sec > 0;

  if (hasHistorical) {
    return `±${formatDurationEstimate(count * (renderQueue.avg_render_sec as number))}`;
  }

  const minPerClip = renderQueue?.fallback_min_sec ?? DEFAULT_FALLBACK_MIN_SEC;
  const maxPerClip = renderQueue?.fallback_max_sec ?? DEFAULT_FALLBACK_MAX_SEC;
  const minTotal = Math.round(count * minPerClip);
  const maxTotal = Math.round(count * maxPerClip);

  if (minTotal < 60 && maxTotal <= 70) {
    return `±${minTotal}–${maxTotal} detik`;
  }

  return `±${formatDurationEstimate(minTotal)}–${formatDurationEstimate(maxTotal)}`;
}

function getClipRenderStatusLabel(
  clip: ClipCrossItem,
  renderQueue?: RenderQueueStatus | null,
): string {
  if (
    clip.active_render_job &&
    (clip.active_render_job.status === "queued" || clip.active_render_job.status === "running")
  ) {
    return "DALAM ANTREAN RENDER";
  }
  if (renderQueue?.paused) {
    return "ANTREAN DIJEDA";
  }
  return "SIAP RENDER";
}

/** Editorial Ready Render page (`/siap-render`) with queue load safeguard and time estimation. */
export function ReadyRenderPage() {
  const [searchParams] = useSearchParams();
  const highlightId = searchParams.get("highlight");
  const [page, setPage] = useState<number>(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmHeavyBatch, setConfirmHeavyBatch] = useState<boolean>(false);
  const [bulkFailure, setBulkFailure] = useState<string | null>(null);
  const { pushNotice } = useNotice();
  const { pushNotice: pushUndoNotice } = useOwnedNotice();

  const initialQueueQuery = useRenderQueue({ refetchInterval: false });
  const platformLimitsQuery = usePlatformLimits();
  const queueHasActive =
    (initialQueueQuery.data?.queued_count ?? 0) > 0 ||
    (initialQueueQuery.data?.running_count ?? 0) > 0;

  const clipsQuery = useClips(
    {
      status: "ready,approved",
      sort: "score_desc",
      page,
      page_size: PAGE_SIZE,
      grouped: true,
    },
    {
      refetchInterval: (data) =>
        materialsPollInterval(data?.items ?? [], queueHasActive ? 2000 : false),
    },
  );

  const items = clipsQuery.data?.items ?? [];
  const total = clipsQuery.data?.total ?? 0;
  const serverTotalPages = clipsQuery.data?.total_pages;
  useClampPage(page, serverTotalPages, setPage);

  const highlightQueryParams = useMemo(
    () => ({ status: "ready,approved", sort: "score_desc", grouped: true }),
    [],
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
  const versionDisclosure = useVersionDisclosure(items, highlightId);
  useHighlightScroll("clip", highlightId, items);
  const totalPages = Math.max(1, serverTotalPages ?? 1);
  const anyClipActive = items.some((clip) => Boolean(clip.active_render_job));

  const renderQueueQuery = useRenderQueue({
    refetchInterval: queueHasActive || anyClipActive ? 2000 : 3000,
  });

  const renderQueue = renderQueueQuery.data ?? initialQueueQuery.data ?? null;
  const isPaused = renderQueue?.paused ?? false;

  const bulkMutation = useBulkClips();
  const renderClipMutation = useRenderClip();
  const rejectClipMutation = useRejectClip();
  const restoreClipMutation = useRestoreClip();
  const readyClipMutation = useReadyClip();
  const pauseQueueMutation = usePauseRenderQueue();
  const resumeQueueMutation = useResumeRenderQueue();

  const renderableIds = items
    .filter((clip) => !clip.active_render_job)
    .map((clip) => clip.id);
  const renderableCount = renderableIds.length;

  const totalEstimateLabel = formatRenderEstimate(renderableCount, renderQueue);
  const singleEstimateLabel = formatRenderEstimate(1, renderQueue);

  const anyMutationPending =
    bulkMutation.isPending ||
    renderClipMutation.isPending ||
    rejectClipMutation.isPending ||
    restoreClipMutation.isPending ||
    readyClipMutation.isPending;

  const queueTogglePending =
    pauseQueueMutation.isPending || resumeQueueMutation.isPending;

  const activeError =
    clipsQuery.error?.message ||
    renderQueueQuery.error?.message ||
    latestFailure([
      { message: pauseQueueMutation.error?.message, at: pauseQueueMutation.submittedAt },
      { message: resumeQueueMutation.error?.message, at: resumeQueueMutation.submittedAt },
      { message: renderClipMutation.error?.message, at: renderClipMutation.submittedAt },
      { message: rejectClipMutation.error?.message, at: rejectClipMutation.submittedAt },
      { message: bulkMutation.error?.message ?? bulkFailure, at: bulkMutation.submittedAt },
      { message: restoreClipMutation.error?.message, at: restoreClipMutation.submittedAt },
      { message: readyClipMutation.error?.message, at: readyClipMutation.submittedAt },
    ]);

  const handleToggleSelect = (clipId: string) => {
    setSelectedIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId],
    );
  };

  const executeBulkRender = (ids: string[], messageFor: (count: number) => string) => {
    if (ids.length === 0) return;
    setBulkFailure(null);
    bulkMutation.mutate(
      { ids, action: "render" },
      {
        onSuccess: (res) => {
          setConfirmHeavyBatch(false);
          setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
          if (res.ok.length > 0) {
            pushNotice({ message: messageFor(res.ok.length) });
          }
          const failed = Object.keys(res.errors ?? {}).length;
          if (failed > 0) setBulkFailure(`${failed} klip gagal dimasukkan ke antrean render.`);
        },
      },
    );
  };

  const executeRenderAll = () => {
    executeBulkRender(renderableIds, (count) => `${count} klip dimasukkan ke antrean render.`);
  };

  const executeRenderGroup = (ids: string[]) => {
    executeBulkRender(ids, (count) => `${count} klip masuk antrean render`);
  };

  const handleRenderAllClick = () => {
    if (renderableCount === 0) return;
    if (renderableCount > HEAVY_BATCH_THRESHOLD) {
      setConfirmHeavyBatch(true);
      return;
    }
    executeRenderAll();
  };

  const handleToggleQueuePause = () => {
    if (isPaused) {
      resumeQueueMutation.mutate(undefined, {
        onSuccess: () => {
          pushNotice({ message: "Antrean render dilanjutkan." });
        },
      });
    } else {
      pauseQueueMutation.mutate(undefined, {
        onSuccess: () => {
          pushNotice({ message: "Antrean render dijeda sementara." });
        },
      });
    }
  };

  const handleRenderSingle = (clipId: string) => {
    setBulkFailure(null);
    renderClipMutation.mutate(clipId, {
      onSuccess: () => {
        pushNotice({ message: "Klip dimasukkan ke antrean render." });
      },
    });
  };

  /** Back to Siap render: restore, then mark ready. A cancelled render is not queued again. */
  const undoReject = async (clipId: string) => {
    try {
      await restoreClipMutation.mutateAsync(clipId);
      await readyClipMutation.mutateAsync(clipId);
    } catch {
      // The message shows through the mutation's error; show what the server has.
      await clipsQuery.refetch();
    }
  };

  const handleRejectSingle = (clip: ClipCrossItem) => {
    const wasQueued = Boolean(clip.active_render_job);
    setBulkFailure(null);
    restoreClipMutation.reset();
    readyClipMutation.reset();
    rejectClipMutation.mutate(clip.id, {
      onSuccess: () => {
        setSelectedIds((prev) => prev.filter((id) => id !== clip.id));
        pushUndoNotice({
          message: wasQueued
            ? "Klip ditolak. Antrean rendernya dibatalkan."
            : "Klip dipindahkan ke arsip ditolak.",
          action: { label: "Urungkan", onClick: () => void undoReject(clip.id) },
        });
      },
    });
  };

  const queueSummarySentence = isPaused
    ? "Antrean render dijeda."
    : renderQueue && (renderQueue.queued_count > 0 || renderQueue.running_count > 0)
      ? `${renderQueue.queued_count + renderQueue.running_count} klip sedang diproses atau mengantre.`
      : "Antrean render aktif.";

  return (
    <AppShell
      summary="Klip yang sudah disetujui dan siap masuk proses render lokal FFmpeg."
    >
      <header className="section-head">
        <div>
          <h1>Siap render</h1>
          <p className="section-deck">
            {clipsQuery.isLoading
              ? "Memuat daftar klip siap render."
              : `${total} klip siap dirender. ${queueSummarySentence}`}
          </p>
        </div>

        <div className="ready-toolbar">
          <button
            type="button"
            className="btn-outline"
            disabled={queueTogglePending}
            onClick={handleToggleQueuePause}
          >
            {isPaused ? "Lanjutkan antrean" : "Jeda antrean"}
          </button>

          <button
            type="button"
            className="btn-signal"
            disabled={renderableCount === 0 || anyMutationPending}
            onClick={handleRenderAllClick}
          >
            {`Render semua (${renderableCount} klip · perkiraan ${totalEstimateLabel})`}
          </button>
        </div>
      </header>

      {confirmHeavyBatch ? (
        <ConfirmBar
          title="PENGAMAN BEBAN ANTREAN RENDER"
          ariaLabel="Konfirmasi render massal"
          message={`Anda akan memasukkan ${renderableCount} klip ke antrean render (perkiraan ${totalEstimateLabel}). Proses render di latar belakang akan memakai CPU secara intensif. Lanjutkan?`}
          confirmLabel="Ya, lanjutkan render"
          cancelLabel="Batal"
          pending={bulkMutation.isPending}
          onConfirm={executeRenderAll}
          onCancel={() => setConfirmHeavyBatch(false)}
        />
      ) : null}

      {activeError ? (
        <StatusNotice role="alert" title="GAGAL MEMPROSES ANTREAN RENDER" message={activeError} />
      ) : null}

      {clipsQuery.isLoading ? (
        <p className="standfirst">Memuat daftar siap render...</p>
      ) : items.length === 0 ? (
        <StatusNotice
          role="status"
          {...emptyListNotice(total, {
            title: "BELUM ADA KLIP SIAP RENDER",
            message: "Belum ada klip yang disetujui untuk dirender. Tinjau usulan klip terlebih dahulu.",
          })}
        />
      ) : (
        <ClipGroupList
          items={items}
          selectedIds={selectedIds}
          disclosure={versionDisclosure}
          renderRow={(slot) => {
            const clip = slot.row.clip;
            const isQueuedOrRunning = Boolean(clip.active_render_job);
            const statusLabel = getClipRenderStatusLabel(clip, renderQueue);

            return (
              <ClipRow
                key={clip.id}
                {...slot}
                variant="compact"
                clip={clip}
                highlighted={highlightId === clip.id}
                selected={selectedIds.includes(clip.id)}
                onToggleSelect={handleToggleSelect}
                platformLimits={platformLimitsQuery.data}
                metaExtra={<span className="caps">{statusLabel}</span>}
                actions={
                  <>
                    <button
                      type="button"
                      className="link-act"
                      disabled={isQueuedOrRunning || anyMutationPending}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRenderSingle(clip.id);
                      }}
                    >
                      {`Render klip ini (${singleEstimateLabel})`}
                    </button>
                    {slot.row.firstOfGroup ? (
                      <RenderTickedRatiosButton
                        clip={clip}
                        items={items}
                        selectedIds={selectedIds}
                        pending={anyMutationPending}
                        onRender={executeRenderGroup}
                      />
                    ) : null}
                    {!isQueuedOrRunning ? (
                      <Link
                        to={`/siap-render/${clip.id}/sunting`}
                        className="link-act is-sub"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Sunting lanjutan
                      </Link>
                    ) : null}
                    {clip.cover_state === "ok" ? (
                      <CoverDownloadButton clipId={clip.id} className="link-act is-sub" />
                    ) : null}
                    {canReject(clip) ? (
                      <button
                        type="button"
                        className="link-act is-sub"
                        disabled={anyMutationPending}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRejectSingle(clip);
                        }}
                      >
                        Tolak
                      </button>
                    ) : null}
                    {!canReject(clip) && isVersion(clip) ? (
                      <VersionDeleteButton clip={clip} disabled={anyMutationPending} />
                    ) : null}
                    {!canReject(clip) && !isVersion(clip) ? (
                      <ElsewhereLinks clip={clip} items={items} />
                    ) : null}
                  </>
                }
                footerExtra={<MaterialsStatusRow clip={clip} />}
              />
            );
          }}
        />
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
