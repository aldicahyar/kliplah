import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  useClips,
  useRenderClip,
  useUpdatePlatformUpload,
  type ClipCrossItem,
  type PlatformName,
} from "../api/clips";
import { useProjects } from "../api/projects";
import { usePlatformLimits } from "../api/system";
import { AppShell } from "../components/AppShell";
import { ClipGroupList } from "../components/clipGroup/ClipGroupList";
import { ClipRow } from "../components/clipGroup/ClipRow";
import { CoverDownloadButton } from "../components/CoverDownloadButton";
import { ElsewhereLinks } from "../components/clipGroup/ElsewhereLinks";
import { VersionDeleteButton } from "../components/clipGroup/VersionDeleteButton";
import { clipCredit } from "../lib/clipCredit";
import { isVersion } from "../lib/clipGroups";
import { emptyListNotice } from "../lib/pendingVersion";
import { useClampPage } from "../lib/useClampPage";
import { EditorialDropdown } from "../components/EditorialDropdown";
import { EditorialProgressBar } from "../components/EditorialProgressBar";
import { LoadingRule } from "../components/LoadingRule";
import { useNotice } from "../components/notice/NoticeProvider";
import { PlatformColophon } from "../components/PlatformColophon";
import { StatusNotice } from "../components/StatusNotice";
import { formatElapsedSince, formatStageDuration, formatStallNotice } from "../lib/format";
import { resolveProjectSearchTitle } from "../lib/search";
import { useHighlightScroll, useLocateHighlightPage } from "../lib/useHighlightScroll";
import { useVersionDisclosure } from "../lib/useVersionDisclosure";

const PAGE_SIZE = 20;

type StatusFilter = "rendered,rendering,render_failed" | "rendered" | "rendering" | "render_failed";
type UploadFilter = "all" | "none_uploaded" | "un_tiktok" | "un_reels" | "un_shorts" | "all_uploaded";

interface UploadFilterQuery {
  platform?: PlatformName;
  uploaded?: boolean;
}

function resolveUploadFilter(filter: UploadFilter): UploadFilterQuery {
  switch (filter) {
    case "none_uploaded":
      return { uploaded: false };
    case "un_tiktok":
      return { platform: "tiktok", uploaded: false };
    case "un_reels":
      return { platform: "reels", uploaded: false };
    case "un_shorts":
      return { platform: "shorts", uploaded: false };
    case "all_uploaded":
      return { uploaded: true };
    default:
      return {};
  }
}

interface CaptionSummary {
  captionText: string;
  hashtagsText: string;
  copyText: string;
}

function extractCaptionSummary(clip: ClipCrossItem): CaptionSummary | null {
  const { captions } = clip;
  if (!captions || typeof captions !== "object") return null;

  const record = captions as Record<string, unknown>;

  let captionText = "";
  let hashtags: string[] = [];

  if (typeof record.caption === "string" || Array.isArray(record.hashtags)) {
    captionText = typeof record.caption === "string" ? record.caption.trim() : "";
    hashtags = Array.isArray(record.hashtags)
      ? record.hashtags.filter((h): h is string => typeof h === "string" && h.trim().length > 0)
      : [];
  } else {
    for (const key of ["tiktok", "reels", "shorts"]) {
      const entry = record[key];
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const rawCaption = typeof obj.caption === "string" ? obj.caption.trim() : "";
      const rawTitle = typeof obj.title === "string" ? obj.title.trim() : "";
      const rawTags = Array.isArray(obj.hashtags)
        ? obj.hashtags.filter((h): h is string => typeof h === "string" && h.trim().length > 0)
        : [];
      if (rawCaption || rawTitle || rawTags.length > 0) {
        captionText = rawCaption || rawTitle;
        hashtags = rawTags;
        break;
      }
    }
  }

  const hashtagsText = hashtags.join(" ");
  if (!captionText && !hashtagsText) return null;
  const copyText = [captionText, clipCredit(clip), hashtagsText].filter(Boolean).join("\n\n");

  return { captionText, hashtagsText, copyText };
}

/** Editorial Rendered page (`/selesai`) for active render monitoring and platform upload colophon. */
export function RenderedPage() {
  const [searchParams] = useSearchParams();
  const highlightId = searchParams.get("highlight");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("rendered,rendering,render_failed");
  const [uploadFilter, setUploadFilter] = useState<UploadFilter>("all");
  const [projectId, setProjectId] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [shouldPoll, setShouldPoll] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copiedClipId, setCopiedClipId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const { pushNotice } = useNotice();

  const projectsQuery = useProjects({ refetchInterval: false });
  const uploadParams = resolveUploadFilter(uploadFilter);

  const clipsQuery = useClips(
    {
      status: statusFilter,
      project_id: projectId || null,
      platform: uploadParams.platform,
      uploaded: uploadParams.uploaded,
      sort: "created_desc",
      page,
      page_size: PAGE_SIZE,
      grouped: true,
    },
    { refetchInterval: shouldPoll ? 2000 : false },
  );

  const items = clipsQuery.data?.items ?? [];
  const total = clipsQuery.data?.total ?? 0;
  const serverTotalPages = clipsQuery.data?.total_pages;
  useClampPage(page, serverTotalPages, setPage);

  const highlightQueryParams = useMemo(
    () => ({
      status: statusFilter,
      project_id: projectId || null,
      platform: uploadParams.platform,
      uploaded: uploadParams.uploaded,
      sort: "created_desc",
      grouped: true,
    }),
    [projectId, statusFilter, uploadParams.platform, uploadParams.uploaded],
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

  useEffect(() => {
    const active = items.some(
      (clip) => clip.status === "rendering" || Boolean(clip.active_render_job),
    );
    setShouldPoll(active);
  }, [items]);

  useEffect(() => {
    if (!shouldPoll) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [shouldPoll]);

  const renderMutation = useRenderClip();
  const uploadMutation = useUpdatePlatformUpload();
  const platformLimitsQuery = usePlatformLimits();

  const activeError =
    clipsQuery.error?.message ||
    renderMutation.error?.message ||
    uploadMutation.error?.message ||
    null;

  const handleToggleSelect = (clipId: string) => {
    setSelectedIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId],
    );
  };

  const handleRerender = (clipId: string) => {
    renderMutation.mutate(clipId, {
      onSuccess: () => {
        pushNotice({ message: "Klip dimasukkan kembali ke antrean render." });
      },
    });
  };

  const handleToggleUpload = (clipId: string, platform: PlatformName, uploaded: boolean) => {
    uploadMutation.mutate({ clipId, platform, uploaded });
  };

  const handleCopyCaption = async (clipId: string, copyText: string) => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(copyText);
      setCopiedClipId(clipId);
    } catch {
      setCopyError("Gagal menyalin caption ke papan klip.");
    }
  };

  const sidebarExtra = (
    <div className="filter-rail">
      <div className="rail-field">
        <label htmlFor="filter-status" className="caps">
          Status render
        </label>
        <EditorialDropdown
          id="filter-status"
          variant="rail"
          ariaLabel="Status render"
          value={statusFilter}
          options={[
            { value: "rendered,rendering,render_failed", label: "Semua" },
            { value: "rendered", label: "Selesai" },
            { value: "rendering", label: "Sedang render" },
            { value: "render_failed", label: "Gagal render" },
          ]}
          onChange={(nextValue) => {
            setStatusFilter(nextValue as StatusFilter);
            setPage(1);
            setSelectedIds([]);
          }}
        />
      </div>

      <div className="rail-field">
        <label htmlFor="filter-upload" className="caps">
          Status unggah
        </label>
        <EditorialDropdown
          id="filter-upload"
          variant="rail"
          ariaLabel="Status unggah"
          value={uploadFilter}
          options={[
            { value: "all", label: "Semua" },
            { value: "none_uploaded", label: "Belum diunggah ke semua" },
            { value: "un_tiktok", label: "Belum ke TT" },
            { value: "un_reels", label: "Belum ke IG" },
            { value: "un_shorts", label: "Belum ke YT" },
            { value: "all_uploaded", label: "Sudah diunggah semua" },
          ]}
          onChange={(nextValue) => {
            setUploadFilter(nextValue as UploadFilter);
            setPage(1);
            setSelectedIds([]);
          }}
        />
      </div>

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
      summary="Pantauan progres render aktif, daftar klip selesai, serta kolofon penanda unggah lintas platform."
      sidebarExtra={sidebarExtra}
    >
      <header className="section-head">
        <div>
          <h1>Selesai render</h1>
          <p className="section-deck">
            {clipsQuery.isLoading
              ? "Memuat daftar klip render."
              : `${total} klip pada catatan render.`}
          </p>
        </div>
      </header>

      {activeError ? (
        <StatusNotice role="alert" title="GAGAL MEMUAT CATATAN RENDER" message={activeError} />
      ) : null}

      {copyError ? (
        <StatusNotice role="alert" title="GAGAL MENYALIN" message={copyError} />
      ) : null}

      {clipsQuery.isLoading ? (
        <LoadingRule label="Memuat daftar klip render" />
      ) : items.length === 0 ? (
        <StatusNotice
          role="status"
          {...emptyListNotice(total, {
            title: "BELUM ADA KLIP SELESAI RENDER",
            message: "Belum ada klip yang selesai dirender atau sesuai dengan penyaringan ini.",
          })}
        />
      ) : (
        <ClipGroupList
          items={items}
          selectedIds={selectedIds}
          disclosure={versionDisclosure}
          renderRow={(slot) => {
            const { clip, primary } = slot.row;
            const isRendering = clip.status === "rendering";
            const isFailed = clip.status === "render_failed";
            const isRendered = clip.status === "rendered";
            const rawProgress = clip.active_render_job?.progress ?? 0;
            const clampedProgress = Math.min(
              1,
              Math.max(0, Number.isFinite(rawProgress) ? rawProgress : 0),
            );
            const progressPct = Math.round(clampedProgress * 100);
            const elapsedSec = isRendering
              ? formatElapsedSince(clip.active_render_job?.started_at ?? clip.updated_at, nowMs)
              : null;
            const stallText = isRendering
              ? formatStallNotice(
                  clip.active_render_job?.last_progress_at,
                  clip.active_render_job?.started_at ?? clip.updated_at,
                  nowMs,
                )
              : null;
            const captionSummary = isRendered ? extractCaptionSummary(clip) : null;
            const primaryCaption =
              primary && primary.status === "rendered"
                ? extractCaptionSummary(primary)
                : null;
            const hideDuplicateCaption =
              captionSummary !== null &&
              captionSummary.captionText === primaryCaption?.captionText &&
              captionSummary.hashtagsText === primaryCaption.hashtagsText;

            const metaExtra = (
              <>
                {isRendering ? (
                  <>
                    <span className="caps">SEDANG RENDER</span>
                    <span className="tabular">{`${progressPct}%`}</span>
                  </>
                ) : null}
                {isFailed ? <span className="caps">RENDER GAGAL</span> : null}
                {isRendered ? (
                  <>
                    <span className="caps">SELESAI RENDER</span>
                    {clip.needs_rerender ? <span className="caps">PERLU RENDER ULANG</span> : null}
                  </>
                ) : null}
              </>
            );

            const actions = (
              <>
                {isFailed || (isRendered && clip.needs_rerender) ? (
                  <button
                    type="button"
                    className="link-act"
                    disabled={renderMutation.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRerender(clip.id);
                    }}
                  >
                    Render ulang
                  </button>
                ) : null}

                {isRendered ? (
                  <PlatformColophon
                    uploads={clip.platform_uploads}
                    disabled={uploadMutation.isPending}
                    onToggle={(platform, uploaded) =>
                      handleToggleUpload(clip.id, platform, uploaded)
                    }
                  />
                ) : null}

                {clip.cover_state === "ok" ? (
                  <CoverDownloadButton clipId={clip.id} className="link-act is-sub" />
                ) : null}

                {isVersion(clip) ? (
                  <VersionDeleteButton clip={clip} disabled={isRendering} />
                ) : (
                  <ElsewhereLinks clip={clip} items={items} />
                )}
              </>
            );

            const footerExtra = isRendering ? (
              <EditorialProgressBar
                progressPct={rawProgress > 0 ? progressPct : null}
                label={`Progres render ${clip.hook_text || "klip"}`}
                detailText={rawProgress > 0 ? `Merender · ${progressPct}%` : "Memulai render..."}
                durationText={elapsedSec !== null ? formatStageDuration(elapsedSec) : null}
                stallText={stallText}
              />
            ) : isFailed ? (
              <p className="key-footnote">
                {clip.active_render_job?.error_message || "Proses render gagal dijalankan."}
              </p>
            ) : captionSummary ? (
              <div className={hideDuplicateCaption ? undefined : "clip-caption-box"}>
                {!hideDuplicateCaption && captionSummary.captionText ? (
                  <p className="clip-caption-text">{captionSummary.captionText}</p>
                ) : null}
                {!hideDuplicateCaption && captionSummary.hashtagsText ? (
                  <p className="clip-caption-tags">{captionSummary.hashtagsText}</p>
                ) : null}
                <div className="clip-caption-actions">
                  <button
                    type="button"
                    className="link-act"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCopyCaption(clip.id, captionSummary.copyText);
                    }}
                  >
                    Salin caption
                  </button>
                  {copiedClipId === clip.id ? <span className="caps">Tersalin</span> : null}
                </div>
              </div>
            ) : undefined;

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
                metaExtra={metaExtra}
                actions={actions}
                footerExtra={footerExtra}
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
