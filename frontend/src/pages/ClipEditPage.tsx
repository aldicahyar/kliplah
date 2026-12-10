import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useClip, useRenderClip } from "../api/clips";
import { ApiError } from "../api/client";
import { useProjectDetail, useProjectTranscript } from "../api/projects";
import { useFonts, useRenderQueue } from "../api/system";
import { ClipSourcePlayer, type PlayerCommand } from "../components/ClipSourcePlayer";
import { ClipTrimControls } from "../components/ClipTrimControls";
import { HookEditor } from "../components/HookEditor";
import { LayoutTimeline } from "../components/LayoutTimeline";
import { LoadingRule } from "../components/LoadingRule";
import { LogoEditor } from "../components/LogoEditor";
import { OverlayEditor } from "../components/OverlayEditor";
import { StatusNotice } from "../components/StatusNotice";
import { StyleEditor } from "../components/StyleEditor";
import { SubtitleEditor } from "../components/SubtitleEditor";
import {
  normalizeClipPieces,
  resolveHookOverlayStyle,
  resolveSubtitleOverlayStyle,
} from "../lib/clipPreview";
import { nudgeBound, type TrimEdge, type TrimStep } from "../lib/clipTrim";
import { parseOverlays, type Overlay } from "../lib/overlayEdit";
import { formatRenderEstimate } from "./ReadyRenderPage";
import { useClipSaveQueue } from "../lib/useClipSaveQueue";

export type EditSection = "subtitel" | "gaya" | "bingkai" | "teks";

export type EffectiveStyle = Record<string, unknown>;

export interface EditTabSlotProps {
  clip: NonNullable<ReturnType<typeof useClip>["data"]>;
  locked: boolean;
  enqueue: ReturnType<typeof useClipSaveQueue>["enqueue"];
  playerTime: number;
  playerPlaying?: boolean;
  seek: (t: number) => void;
  onDraftStyle?: (style: EffectiveStyle | null) => void;
  onDraftLayout?: (segments: unknown[] | null) => void;
  onDraftOverlays?: (overlays: unknown[] | null) => void;
  registerFlush?: (flush: (() => void) | null) => void;
}

function parseEditSection(raw: string | null): EditSection {
  if (raw === "gaya" || raw === "bingkai" || raw === "teks") return raw;
  return "subtitel";
}

export function ClipEditPage() {
  const { clipId } = useParams<{ clipId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const activeSection: EditSection = parseEditSection(searchParams.get("bagian"));
  const [pollInterval, setPollInterval] = useState<number | false>(false);

  const clipQuery = useClip(clipId, { refetchInterval: pollInterval });
  const clip = clipQuery.data;

  const isLocked = Boolean(
    clip &&
      (clip.status === "rendering" ||
        clip.active_render_job?.status === "queued" ||
        clip.active_render_job?.status === "running"),
  );

  useEffect(() => {
    setPollInterval(isLocked ? 3000 : false);
  }, [isLocked]);

  const projectQuery = useProjectDetail(clip?.project_id ?? undefined);
  const transcriptQuery = useProjectTranscript(clip?.project_id ?? "", Boolean(clip?.project_id));
  const renderQueueQuery = useRenderQueue();
  const fontsQuery = useFonts();
  const renderMutation = useRenderClip();

  const { enqueue, pending, trimPending, error: saveError } = useClipSaveQueue(clipId ?? "");
  const [renderError, setRenderError] = useState<string | null>(null);
  const [hookEditing, setHookEditing] = useState(false);
  const [draftStyle, setDraftStyle] = useState<EffectiveStyle | null>(null);
  const [draftLayoutSegments, setDraftLayoutSegments] = useState<unknown[] | null>(null);
  const [draftOverlays, setDraftOverlays] = useState<Overlay[] | null>(null);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [playerTime, setPlayerTime] = useState(0);
  const [playerPlaying, setPlayerPlaying] = useState(false);
  const [playerCommand, setPlayerCommand] = useState<PlayerCommand | null>(null);
  const cmdSeqRef = useRef(0);
  const flushersRef = useRef<Map<string, () => void>>(new Map());
  const flushRegistrarsRef = useRef<Map<string, (flush: (() => void) | null) => void>>(new Map());
  const registerFlushFor = useCallback((key: string) => {
    let fn = flushRegistrarsRef.current.get(key);
    if (!fn) {
      fn = (flush: (() => void) | null) => {
        if (flush) {
          flushersRef.current.set(key, flush);
        } else {
          flushersRef.current.delete(key);
        }
      };
      flushRegistrarsRef.current.set(key, fn);
    }
    return fn;
  }, []);

  const handleTimeChange = useCallback((t: number, playing: boolean) => {
    setPlayerTime(t);
    setPlayerPlaying(playing);
  }, []);

  const seek = useCallback((atSec: number) => {
    cmdSeqRef.current += 1;
    setPlayerCommand({ seq: cmdSeqRef.current, kind: "seek", atSec });
  }, []);

  const switchSection = (section: EditSection) => {
    const next = new URLSearchParams(searchParams);
    next.set("bagian", section);
    setSearchParams(next, { replace: true });
  };

  const activeStyle = useMemo(
    () => (draftStyle ?? (clip?.effective_style as EffectiveStyle | undefined) ?? {}),
    [draftStyle, clip?.effective_style],
  );
  const activeFontUrl = useMemo(() => {
    const family = typeof activeStyle.font_family === "string" ? activeStyle.font_family : "";
    return fontsQuery.data?.find((f) => f.family === family)?.file_url;
  }, [activeStyle.font_family, fontsQuery.data]);

  const hookStyle = useMemo(() => resolveHookOverlayStyle(activeStyle, {}), [activeStyle]);
  const subtitleStyle = useMemo(() => resolveSubtitleOverlayStyle(activeStyle, {}), [activeStyle]);
  const activeOverlays = useMemo(
    () => draftOverlays ?? parseOverlays(clip?.overlays ?? []),
    [draftOverlays, clip?.overlays],
  );
  const activeLogo = useMemo(() => {
    const raw = activeStyle.logo;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (obj.enabled === false || typeof obj.asset_id !== "string" || !obj.asset_id) return null;
    return {
      url: `/api/assets/${encodeURIComponent(obj.asset_id)}/file`,
      anchor: typeof obj.anchor === "string" ? obj.anchor : "top-right",
      size: typeof obj.size === "number" && obj.size > 0 ? obj.size : 160,
      opacity: typeof obj.opacity === "number" ? obj.opacity : 0.9,
    };
  }, [activeStyle.logo]);

  const overlayMoveRef = useRef<
    ((id: string, x: number, y: number, final: boolean, opts?: { debounce?: boolean; delta?: boolean }) => void) | null
  >(null);
  const registerOverlayMove = useCallback(
    (
      fn:
        | ((id: string, x: number, y: number, final: boolean, opts?: { debounce?: boolean; delta?: boolean }) => void)
        | null,
    ) => {
      overlayMoveRef.current = fn;
    },
    [],
  );
  const handleOverlayMove = useCallback(
    (id: string, x: number, y: number, final: boolean, opts?: { debounce?: boolean; delta?: boolean }) => {
      overlayMoveRef.current?.(id, x, y, final, opts);
    },
    [],
  );

  if (clipQuery.isLoading) {
    return (
      <section className="clip-edit-page">
        <LoadingRule label="Memuat klip" />
      </section>
    );
  }

  if (clipQuery.isError || !clip) {
    return (
      <section className="clip-edit-page">
        <div className="clip-edit-topbar">
          <Link to="/siap-render" className="link-act">
            Kembali ke daftar
          </Link>
        </div>
        <StatusNotice role="alert" title="KLIP TIDAK DITEMUKAN" message="Klip tidak ditemukan." />
      </section>
    );
  }

  const projectId = clip.project_id ?? "";
  const pieces = normalizeClipPieces(clip.pieces, projectId);
  const project = projectQuery.data?.project;
  const sentences = transcriptQuery.data?.sentences ?? [];
  const durationSec =
    typeof transcriptQuery.data?.duration === "number"
      ? transcriptQuery.data.duration
      : (project?.duration_sec ?? null);
  const singleEstimateLabel = formatRenderEstimate(1, renderQueueQuery.data);
  const headline = clip.hook_text?.trim() || "Tanpa hook";

  const handleTrimNudge = (edge: TrimEdge, step: TrimStep) => {
    if (isLocked) return;
    void enqueue(
      (latest) => {
        const latestPieces = normalizeClipPieces(latest.pieces, latest.project_id ?? "");
        const nextPieces = nudgeBound(latestPieces, edge, step, sentences, { durationSec });
        if (!nextPieces) return null;
        return {
          pieces: nextPieces.map((p) => ({
            project_id: p.projectId,
            start: p.start,
            end: p.end,
          })),
        };
      },
      { kind: "trim" },
    );
  };

  const handleTrimReset = () => {
    if (isLocked || !clip.materials_pieces) return;
    void enqueue(
      (latest) => {
        if (!latest.materials_pieces) return null;
        const orig = normalizeClipPieces(latest.materials_pieces, latest.project_id ?? "");
        return {
          pieces: orig.map((p) => ({
            project_id: p.projectId,
            start: p.start,
            end: p.end,
          })),
        };
      },
      { kind: "trim" },
    );
  };

  const handleRender = async () => {
    if (isLocked) return;
    setRenderError(null);
    // Render what the user sees: send all editor changes still in the debounce, then wait for every queued save.
    for (const flush of flushersRef.current.values()) {
      flush();
    }
    await enqueue(() => null);
    try {
      await renderMutation.mutateAsync(clip.id);
      navigate(`/siap-render?highlight=${encodeURIComponent(clip.id)}`);
    } catch (err) {
      setRenderError(err instanceof ApiError ? err.message : "Gagal memasukkan klip ke antrean render.");
    }
  };

  return (
    <section className="clip-edit-page">
      <header className="clip-edit-topbar">
        <div className="clip-edit-title-row">
          <span className="caps">{`Siap render / Klip #${clip.rank}`}</span>
          <h1 className="clip-edit-headline">{headline}</h1>
        </div>
        <div className="clip-edit-topbar-actions">
          {pending ? <span className="key-footnote">Menyimpan...</span> : null}
          <Link to="/siap-render" className="link-act is-sub">
            Kembali ke daftar
          </Link>
        </div>
      </header>

      {isLocked ? (
        <StatusNotice
          role="status"
          title="SEDANG DIRENDER"
          message="Klip sedang dalam antrean render. Suntingan dibuka lagi setelah render selesai atau dibatalkan."
        />
      ) : clip.status === "rendered" ? (
        <StatusNotice
          role="status"
          title="SUDAH DIRENDER"
          message="Klip ini sudah dirender; suntingan baru berlaku setelah render ulang."
        />
      ) : null}

      {saveError ? <StatusNotice role="alert" title="GAGAL MENYIMPAN" message={saveError} /> : null}
      {renderError ? <StatusNotice role="alert" title="GAGAL MERENDER" message={renderError} /> : null}

      <div className="clip-edit-grid">
        <div className="clip-edit-left">
          {projectId ? (
            <ClipSourcePlayer
              clipId={clip.id}
              projectId={projectId}
              pieces={clip.pieces}
              projectRanges={project?.ranges}
              hookText={clip.hook_text ?? ""}
              hookStyle={hookStyle}
              layoutSegments={draftLayoutSegments ?? clip.layout_segments}
              autoLayoutSegments={clip.auto_layout_segments}
              subtitles={clip.subtitles}
              subtitleStyle={subtitleStyle}
              effectiveStyle={activeStyle}
              fontUrl={activeFontUrl}
              autoPlay={false}
              playerCommand={playerCommand}
              onTimeChange={handleTimeChange}
              saveLayoutVia={(build) =>
                enqueue((latest) => {
                  const segments = build(latest);
                  return segments ? { layout_segments: segments } : null;
                })
              }
              layoutDisabled={isLocked || trimPending}
              overlays={activeOverlays}
              selectedOverlayId={activeSection === "teks" ? selectedOverlayId : null}
              onOverlayMove={activeSection === "teks" ? handleOverlayMove : undefined}
              logo={activeLogo}
            />
          ) : null}

          <div className={isLocked ? "clip-edit-locked-block" : undefined}>
            <ClipTrimControls
              pieces={pieces}
              sentences={sentences}
              durationSec={durationSec}
              projectMinSec={project?.min_clip_sec ?? null}
              projectMaxSec={project?.max_clip_sec ?? null}
              onNudge={handleTrimNudge}
              onReset={handleTrimReset}
              canReset={Boolean(clip.materials_stale && clip.materials_pieces)}
              error={null}
            />
          </div>

          <HookEditor
            hookText={clip.hook_text ?? ""}
            hookOptions={Array.isArray(clip.hook_options) ? clip.hook_options : []}
            edited={(clip.edited_fields ?? []).includes("hook_text")}
            disabled={isLocked || pending}
            editing={hookEditing}
            onStartEdit={() => setHookEditing(true)}
            onCancel={() => setHookEditing(false)}
            onSave={(text) => {
              setHookEditing(false);
              if (text !== (clip.hook_text ?? "")) {
                void enqueue(() => ({ hook_text: text }));
              }
            }}
            onPickOption={(option) => {
              setHookEditing(false);
              void enqueue(() => ({ hook_text: option }));
            }}
          />

          <div className="clip-edit-render-row">
            <button
              type="button"
              className="btn-signal"
              disabled={isLocked || renderMutation.isPending}
              onClick={() => void handleRender()}
            >
              {`Render klip ini (${singleEstimateLabel})`}
            </button>
          </div>
        </div>

        <div className="clip-edit-right">
          <div className="clip-edit-tabs" role="tablist" aria-label="Bagian sunting">
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === "subtitel"}
              className={`clip-edit-tab${activeSection === "subtitel" ? " is-active" : ""}`}
              onClick={() => switchSection("subtitel")}
            >
              Subtitel
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === "gaya"}
              className={`clip-edit-tab${activeSection === "gaya" ? " is-active" : ""}`}
              onClick={() => switchSection("gaya")}
            >
              Gaya
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === "bingkai"}
              className={`clip-edit-tab${activeSection === "bingkai" ? " is-active" : ""}`}
              onClick={() => switchSection("bingkai")}
            >
              Bingkai
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === "teks"}
              className={`clip-edit-tab${activeSection === "teks" ? " is-active" : ""}`}
              onClick={() => switchSection("teks")}
            >
              Teks dan logo
            </button>
          </div>

          <div role="tabpanel" className="clip-edit-panel">
            {activeSection === "subtitel" ? (
              <div>
                {trimPending ? (
                  <p className="key-footnote">Menyimpan batas klip...</p>
                ) : null}
                <SubtitleEditor
                  clip={clip}
                  locked={isLocked || trimPending}
                  enqueue={enqueue}
                  playerTime={playerTime}
                  playerPlaying={playerPlaying}
                  seek={seek}
                  language={project?.source_language ?? transcriptQuery.data?.language ?? null}
                />
              </div>
            ) : activeSection === "gaya" ? (
              <StyleEditor
                clip={clip}
                locked={isLocked}
                enqueue={enqueue}
                onDraftStyle={setDraftStyle}
                registerFlush={registerFlushFor("gaya")}
              />
            ) : activeSection === "bingkai" ? (
              <div>
                {trimPending ? (
                  <p className="key-footnote">Menyimpan batas klip...</p>
                ) : null}
                <LayoutTimeline
                  clip={clip}
                  locked={isLocked || trimPending}
                  enqueue={enqueue}
                  playerTime={playerTime}
                  playerPlaying={playerPlaying}
                  seek={seek}
                  hasFacecam={Boolean(project?.facecam_box)}
                  onDraftLayout={setDraftLayoutSegments}
                  registerFlush={registerFlushFor("bingkai")}
                />
              </div>
            ) : (
              <div className="teks-logo-panel">
                {trimPending ? (
                  <p className="key-footnote">Menyimpan batas klip...</p>
                ) : null}
                <OverlayEditor
                  clip={clip}
                  locked={isLocked || trimPending}
                  enqueue={enqueue}
                  playerTime={playerTime}
                  seek={seek}
                  selectedId={selectedOverlayId}
                  onSelectId={setSelectedOverlayId}
                  onDraftOverlays={setDraftOverlays}
                  registerFlush={registerFlushFor("label")}
                  registerMove={registerOverlayMove}
                />
                <LogoEditor
                  clip={clip}
                  locked={isLocked}
                  enqueue={enqueue}
                  onDraftStyle={setDraftStyle}
                  registerFlush={registerFlushFor("logo")}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
