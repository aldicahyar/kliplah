import { useEffect, useState } from "react";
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
import { ClipEntry } from "../components/ClipEntry";
import { PlatformColophon } from "../components/PlatformColophon";
import { StatusNotice } from "../components/StatusNotice";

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

function extractCaptionSummary(captions: ClipCrossItem["captions"]): CaptionSummary | null {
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
  const copyText = [captionText, hashtagsText].filter(Boolean).join("\n\n");
  if (!copyText) return null;

  return { captionText, hashtagsText, copyText };
}

/** Editorial Rendered page (`/selesai`) for active render monitoring and platform upload colophon. */
export function RenderedPage() {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("rendered,rendering,render_failed");
  const [uploadFilter, setUploadFilter] = useState<UploadFilter>("all");
  const [projectId, setProjectId] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [shouldPoll, setShouldPoll] = useState<boolean>(false);
  const [copiedClipId, setCopiedClipId] = useState<string | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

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
    },
    { refetchInterval: shouldPoll ? 2000 : false },
  );

  const items = clipsQuery.data?.items ?? [];
  const total = clipsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  useEffect(() => {
    const active = items.some(
      (clip) => clip.status === "rendering" || Boolean(clip.active_render_job),
    );
    setShouldPoll(active);
  }, [items]);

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
    setFeedbackNotice(null);
    renderMutation.mutate(clipId, {
      onSuccess: () => {
        setFeedbackNotice("Klip dimasukkan kembali ke antrean render.");
      },
    });
  };

  const handleToggleUpload = (clipId: string, platform: PlatformName, uploaded: boolean) => {
    setFeedbackNotice(null);
    uploadMutation.mutate({ clipId, platform, uploaded });
  };

  const handleCopyCaption = async (clipId: string, copyText: string) => {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopiedClipId(clipId);
    } catch {
      setFeedbackNotice("Gagal menyalin caption ke papan klip.");
    }
  };

  const sidebarExtra = (
    <div className="filter-rail">
      <div className="rail-field">
        <label htmlFor="filter-status" className="caps">
          Status render
        </label>
        <select
          id="filter-status"
          className="rail-select"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as StatusFilter);
            setPage(1);
            setSelectedIds([]);
          }}
        >
          <option value="rendered,rendering,render_failed">Semua</option>
          <option value="rendered">Selesai</option>
          <option value="rendering">Sedang render</option>
          <option value="render_failed">Gagal render</option>
        </select>
      </div>

      <div className="rail-field">
        <label htmlFor="filter-upload" className="caps">
          Status unggah
        </label>
        <select
          id="filter-upload"
          className="rail-select"
          value={uploadFilter}
          onChange={(e) => {
            setUploadFilter(e.target.value as UploadFilter);
            setPage(1);
            setSelectedIds([]);
          }}
        >
          <option value="all">Semua</option>
          <option value="none_uploaded">Belum diunggah ke semua</option>
          <option value="un_tiktok">Belum ke TT</option>
          <option value="un_reels">Belum ke IG</option>
          <option value="un_shorts">Belum ke YT</option>
          <option value="all_uploaded">Sudah diunggah semua</option>
        </select>
      </div>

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

      {feedbackNotice ? (
        <StatusNotice role="status" title="PEMBARUAN RENDER" message={feedbackNotice} />
      ) : null}

      {clipsQuery.isLoading ? (
        <p className="standfirst">Memuat daftar klip render...</p>
      ) : items.length === 0 ? (
        <StatusNotice
          role="status"
          title="BELUM ADA KLIP SELESAI RENDER"
          message="Belum ada klip yang selesai dirender atau sesuai dengan penyaringan ini."
        />
      ) : (
        <div className="clip-list">
          {items.map((clip) => {
            const isRendering = clip.status === "rendering";
            const isFailed = clip.status === "render_failed";
            const isRendered = clip.status === "rendered";
            const progressPct = Math.round(clip.active_render_job?.progress ?? 0);
            const captionSummary = isRendered ? extractCaptionSummary(clip.captions) : null;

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
              </>
            );

            const footerExtra = isFailed ? (
              <p className="key-footnote">
                {clip.active_render_job?.error_message || "Proses render gagal dijalankan."}
              </p>
            ) : captionSummary ? (
              <div className="clip-caption-box">
                {captionSummary.captionText ? (
                  <p className="clip-caption-text">{captionSummary.captionText}</p>
                ) : null}
                {captionSummary.hashtagsText ? (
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
              <ClipEntry
                key={clip.id}
                variant="compact"
                clip={clip}
                selected={selectedIds.includes(clip.id)}
                onToggleSelect={handleToggleSelect}
                platformLimits={platformLimitsQuery.data}
                metaExtra={metaExtra}
                actions={actions}
                footerExtra={footerExtra}
              />
            );
          })}
        </div>
      )}

      {total > PAGE_SIZE ? (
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
