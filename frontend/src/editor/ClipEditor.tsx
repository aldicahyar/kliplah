import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useRenderClip } from "../api/clips";
import { ApiError } from "../api/client";
import { useProjectDetail, useProjectTranscript } from "../api/projects";
import { useFonts, useRenderQueue } from "../api/system";
import { LoadingRule } from "../components/LoadingRule";
import { StatusNotice } from "../components/StatusNotice";
import { useClipPlayback } from "../lib/useClipPlayback";
import { formatRenderEstimate } from "../pages/ReadyRenderPage";
import {
  EditorLibrary,
  parseEditorCategory,
  type EditorCategory,
} from "./library/EditorLibrary";
import { PropertiesPanel } from "./properties/PropertiesPanel";
import type { Selection } from "./selection";
import {
  EDITOR_SHORTCUT_GROUPS,
  editorKeyAction,
  isTypingTarget,
} from "./shortcuts";
import { EditorStage } from "./stage/EditorStage";
import {
  EditorTimeline,
  readTimelineMode,
  type TimelineMode,
} from "./timeline/EditorTimeline";
import { clampZoom, type TimelineView } from "./timelineMath";
import { useEditorDoc } from "./useEditorDoc";

export interface ClipEditorProps {
  clipId: string;
}

const MIN_TIMELINE_H = 140;
const MAX_TIMELINE_H = 400;
const DEFAULT_TIMELINE_H = 200;

function clampTimelineHeight(h: number): number {
  return Math.max(MIN_TIMELINE_H, Math.min(MAX_TIMELINE_H, Math.round(h)));
}

function useIsNarrow(query = "(max-width: 960px)"): boolean {
  const [narrow, setNarrow] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    setNarrow(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setNarrow(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return narrow;
}

export function ClipEditor({ clipId }: ClipEditorProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const category = parseEditorCategory(searchParams.get("bagian"));
  const setCategory = (next: EditorCategory) => {
    const sp = new URLSearchParams(searchParams);
    sp.set("bagian", next);
    setSearchParams(sp, { replace: true });
  };
  const isNarrow = useIsNarrow();

  const [projectMeta, setProjectMeta] = useState<{
    language: string | null;
    hasFacecam: boolean;
  }>({ language: null, hasFacecam: false });

  const editor = useEditorDoc(clipId, projectMeta);
  const {
    clip,
    isLoading,
    isError,
    doc,
    locked,
    trimPending,
    saveState,
    saveError,
    notice,
    canUndo,
    canRedo,
    undo,
    redo,
    flushNow,
    retry,
    revertToSaved,
  } = editor;

  const projectQuery = useProjectDetail(clip?.project_id ?? undefined);
  const transcriptQuery = useProjectTranscript(clip?.project_id ?? "", Boolean(clip?.project_id));
  const renderQueueQuery = useRenderQueue();
  const fontsQuery = useFonts();
  const renderMutation = useRenderClip();
  const [safeArea, setSafeArea] = useState(false);

  const projectRanges = useMemo(
    () => projectQuery.data?.ranges?.map((r) => [r.start, r.end]),
    [projectQuery.data?.ranges],
  );

  const playback = useClipPlayback({
    clipId: clip?.id,
    projectId: clip?.project_id ?? "",
    pieces: doc?.pieces ?? clip?.pieces ?? [],
    projectRanges,
    durationSec: editor.ctx.duration,
    autoPlay: false,
  });

  const dragStartRef = useRef<{ y: number; height: number } | null>(null);

  useEffect(() => {
    const language =
      projectQuery.data?.project?.source_language ?? transcriptQuery.data?.language ?? null;
    const hasFacecam = Boolean(projectQuery.data?.project?.facecam_box);
    setProjectMeta((prev) =>
      prev.language === language && prev.hasFacecam === hasFacecam
        ? prev
        : { language, hasFacecam },
    );
  }, [
    projectQuery.data?.project?.source_language,
    projectQuery.data?.project?.facecam_box,
    transcriptQuery.data?.language,
  ]);

  const [selection, setSelection] = useState<Selection>(null);
  const seek = playback.seek;

  const [timelineHeight, setTimelineHeight] = useState(DEFAULT_TIMELINE_H);
  const [timelineMode, setTimelineMode] = useState<TimelineMode>(() => readTimelineMode());
  const [timelineView, setTimelineView] = useState<TimelineView>({
    pxPerSec: 40,
    scrollLeft: 0,
    width: 800,
  });
  const [libraryDrawerOpen, setLibraryDrawerOpen] = useState(false);
  const [propsDrawerOpen, setPropsDrawerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    if (editor.ctx.duration > 0) {
      setTimelineView((v) => ({
        ...v,
        pxPerSec: clampZoom(v.pxPerSec, editor.ctx.duration, v.width),
      }));
    }
  }, [editor.ctx.duration]);

  const handleResizerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragStartRef.current = { y: e.clientY, height: timelineHeight };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handleResizerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dy = dragStartRef.current.y - e.clientY;
    setTimelineHeight(clampTimelineHeight(dragStartRef.current.height + dy));
  };

  const handleResizerPointerUp = () => {
    dragStartRef.current = null;
  };

  const handleResizerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setTimelineHeight((h) => clampTimelineHeight(h + 16));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setTimelineHeight((h) => clampTimelineHeight(h - 16));
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      const action = editorKeyAction(e);
      if (!action) return;
      e.preventDefault();
      switch (action) {
        case "toggle":
          playback.toggle();
          break;
        case "frameBack":
          playback.stepFrame(-1);
          break;
        case "frameFwd":
          playback.stepFrame(1);
          break;
        case "secBack":
          playback.seekBy(-1);
          break;
        case "secFwd":
          playback.seekBy(1);
          break;
        case "home":
          playback.seek(0);
          break;
        case "end":
          playback.seek(playback.duration);
          break;
        case "delete":
          if (!locked && !trimPending && selection) {
            if (selection.kind === "overlay") {
              editor.dispatch({ type: "removeOverlay", id: selection.id });
              setSelection(null);
            } else if (selection.kind === "line") {
              editor.dispatch({ type: "removeLine", id: selection.id });
              setSelection(null);
            }
          }
          break;
        case "undo":
          editor.undo();
          break;
        case "redo":
          editor.redo();
          break;
        case "escape":
          if (shortcutsOpen) {
            setShortcutsOpen(false);
          } else {
            setSelection(null);
          }
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [playback, locked, trimPending, selection, editor, shortcutsOpen]);

  const singleEstimateLabel = useMemo(
    () => formatRenderEstimate(1, renderQueueQuery.data),
    [renderQueueQuery.data],
  );

  const handleRender = async () => {
    if (!clip || locked || renderMutation.isPending) return;
    setRenderError(null);
    try {
      const ok = await flushNow();
      if (!ok) {
        setRenderError("Perubahan belum tersimpan. Simpan dulu sebelum merender.");
        return;
      }
      await renderMutation.mutateAsync(clip.id);
      navigate(`/siap-render?highlight=${encodeURIComponent(clip.id)}`);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Gagal memulai render klip.";
      setRenderError(msg);
    }
  };

  if (isLoading) {
    return (
      <div className="theme-dark editor-root editor-empty">
        <LoadingRule label="Memuat editor klip..." />
      </div>
    );
  }

  if (isError || !clip || !doc) {
    return (
      <div className="theme-dark editor-root editor-empty">
        <StatusNotice
          title="Klip tidak ditemukan."
          action={
            <Link to="/siap-render" className="editor-back-link">
              Kembali ke Siap render
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="theme-dark editor-root">
      <header className="editor-topbar">
        <div className="editor-topbar-left">
          <Link
            to="/siap-render"
            className="editor-back-link"
            onClick={() => {
              void flushNow();
            }}
          >
            &larr; Siap render
          </Link>
          <h1 className="editor-title">
            {`Klip #${clip.rank} · ${doc.hook_text || "Tanpa hook"}`}
          </h1>
        </div>

        <div className="editor-topbar-center">
          <span
            className={`editor-save-status is-${saveState}`}
            role="status"
            aria-live="polite"
          >
            {saveState === "saved"
              ? "Tersimpan"
              : saveState === "saving"
                ? "Menyimpan..."
                : "Gagal menyimpan"}
          </span>
          {saveState === "error" ? (
            <span className="editor-save-error">
              {saveError ? <span className="editor-save-error-msg">{saveError}</span> : null}
              <button type="button" className="editor-btn" onClick={retry}>
                Coba lagi
              </button>
              <button type="button" className="editor-btn" onClick={revertToSaved}>
                Kembalikan ke versi tersimpan
              </button>
            </span>
          ) : null}
        </div>

        <div className="editor-topbar-right">
          {isNarrow ? (
            <>
              <button
                type="button"
                className="editor-btn"
                aria-expanded={libraryDrawerOpen}
                onClick={() => setLibraryDrawerOpen((v) => !v)}
              >
                Pustaka
              </button>
              <button
                type="button"
                className="editor-btn"
                aria-expanded={propsDrawerOpen}
                onClick={() => setPropsDrawerOpen((v) => !v)}
              >
                Properti
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="editor-btn"
            disabled={!canUndo || locked || trimPending}
            onClick={undo}
          >
            Urungkan
          </button>
          <button
            type="button"
            className="editor-btn"
            disabled={!canRedo || locked || trimPending}
            onClick={redo}
          >
            Ulangi
          </button>
          <button
            type="button"
            className="editor-btn"
            aria-expanded={shortcutsOpen}
            onClick={() => setShortcutsOpen((v) => !v)}
          >
            Pintasan (?)
          </button>
          <button
            type="button"
            className="btn-signal"
            disabled={locked || trimPending || renderMutation.isPending}
            onClick={() => void handleRender()}
          >
            {`Render klip ini (${singleEstimateLabel})`}
          </button>
        </div>
      </header>

      {locked ? (
        <div className="editor-banner" role="status">
          Klip sedang dalam antrean render. Suntingan dibuka lagi setelah render selesai atau dibatalkan.
        </div>
      ) : clip.status === "rendered" ? (
        <div className="editor-banner" role="status">
          Klip ini sudah dirender; suntingan baru berlaku setelah render ulang.
        </div>
      ) : null}

      {notice ? (
        <div className="editor-banner" role="status">
          {notice}
        </div>
      ) : null}

      {renderError ? (
        <div className="editor-banner is-error" role="alert">
          {renderError}
        </div>
      ) : null}

      <div className="editor-workspace">
        <aside
          className={`editor-library${isNarrow ? " is-drawer" : ""}${
            isNarrow && libraryDrawerOpen ? " is-open" : ""
          }`}
          aria-label="Pustaka editor"
        >
          <EditorLibrary
            category={category}
            onCategory={(cat) => {
              setCategory(cat);
              if (isNarrow) setLibraryDrawerOpen(true);
            }}
            clipId={clip.id}
            doc={doc}
            ctx={editor.ctx}
            locked={locked || trimPending}
            playerTime={playback.outTime}
            playerPlaying={playback.playing}
            selection={selection}
            onSelect={setSelection}
            seek={seek}
            dispatch={editor.dispatch}
            preview={editor.preview}
            commit={editor.commit}
            projectStyle={(projectQuery.data?.project?.style ?? {}) as Record<string, unknown>}
          />
        </aside>

        <main className="editor-stage" aria-label="Pratinjau klip">
          <EditorStage
            doc={doc}
            ctx={editor.ctx}
            playback={playback}
            fontUrl={
              fontsQuery.data?.find(
                (f) =>
                  f.family ===
                  ((doc.style.font as Record<string, unknown> | undefined)?.family as
                    | string
                    | undefined),
              )?.file_url ?? fontsQuery.data?.[0]?.file_url
            }
            fonts={fontsQuery.data}
            selection={selection}
            onSelect={setSelection}
            safeArea={safeArea}
            onToggleSafeArea={() => setSafeArea((v) => !v)}
          />
        </main>

        <aside
          className={`editor-properties${isNarrow ? " is-drawer" : ""}${
            isNarrow && propsDrawerOpen ? " is-open" : ""
          }`}
          aria-label="Panel properti"
        >
          <PropertiesPanel
            clip={clip}
            doc={doc}
            ctx={editor.ctx}
            locked={locked}
            trimPending={trimPending}
            selection={selection}
            onSelect={setSelection}
            dispatch={editor.dispatch}
            preview={editor.preview}
            commit={editor.commit}
            trim={editor.trim}
            sentences={transcriptQuery.data?.sentences ?? []}
            sourceDuration={
              projectQuery.data?.project?.duration_sec ??
              transcriptQuery.data?.duration ??
              null
            }
            projectMinSec={projectQuery.data?.project?.min_clip_sec ?? null}
            projectMaxSec={projectQuery.data?.project?.max_clip_sec ?? null}
            onOpenStyle={() => {
              setCategory("gaya");
              if (isNarrow) setLibraryDrawerOpen(true);
            }}
          />
        </aside>
      </div>

      <div
        className="editor-timeline-wrap"
        style={{ height: `${timelineHeight}px` }}
      >
        <div
          className="editor-timeline-resizer"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Ubah tinggi lajur waktu"
          aria-valuemin={MIN_TIMELINE_H}
          aria-valuemax={MAX_TIMELINE_H}
          aria-valuenow={timelineHeight}
          tabIndex={0}
          onPointerDown={handleResizerPointerDown}
          onPointerMove={handleResizerPointerMove}
          onPointerUp={handleResizerPointerUp}
          onPointerCancel={handleResizerPointerUp}
          onKeyDown={handleResizerKeyDown}
        />
        <section className="editor-timeline" aria-label="Lajur waktu">
          <EditorTimeline
            doc={doc}
            ctx={editor.ctx}
            view={timelineView}
            onView={setTimelineView}
            playerTime={playback.outTime}
            playing={playback.playing}
            seek={seek}
            selection={selection}
            onSelect={setSelection}
            mode={timelineMode}
            onMode={setTimelineMode}
          />
        </section>
      </div>

      {shortcutsOpen ? (
        <div className="editor-shortcuts-panel" role="dialog" aria-label="Daftar pintasan">
          <div className="editor-shortcuts-head">
            <strong>Pintasan keyboard</strong>
            <button type="button" className="editor-btn" onClick={() => setShortcutsOpen(false)}>
              Tutup
            </button>
          </div>
          <div className="editor-shortcuts-groups">
            {EDITOR_SHORTCUT_GROUPS.map((group) => (
              <div key={group.title} className="editor-shortcuts-group">
                <div className="caps key-footnote">{group.title}</div>
                {group.items.map((item) => (
                  <div key={item.keys} className="editor-shortcuts-row">
                    <kbd>{item.keys}</kbd>
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
