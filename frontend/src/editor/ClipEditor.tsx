import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ClipPiece } from "../api/clips";
import { useRenderClip, useVoiceLoudness } from "../api/clips";
import { ApiError } from "../api/client";
import { useProjectDetail, useProjectTranscript } from "../api/projects";
import { useFonts, useImageAssets, useRenderQueue } from "../api/system";
import { LoadingRule } from "../components/LoadingRule";
import { StatusNotice } from "../components/StatusNotice";
import { useClipPlayback } from "../lib/useClipPlayback";
import { formatRenderEstimate } from "../pages/ReadyRenderPage";
import { DEFAULT_AUDIO, soundKeyOf } from "./audio/clipAudio";
import { CopyMusic } from "./audio/CopyMusic";
import { voiceLevel as computeVoiceLevel } from "./audio/mixMath";
import { useRememberedVolumes } from "./audio/useRememberedVolumes";
import { useQuietState } from "./audio/useQuietState";
import { useEditorAudio } from "./audio/useEditorAudio";
import { useSoundAudition } from "./audio/useSoundAudition";
import { useSoundCatalog } from "./audio/useSoundCatalog";
import {
  EditorLibrary,
  parseEditorCategory,
  type EditorCategory,
} from "./library/EditorLibrary";
import { useKeywordStyle } from "./keyword/useKeywordStyle";
import { PropertiesPanel } from "./properties/PropertiesPanel";
import { createPlayheadStore } from "./playheadStore";
import type { Selection } from "./selection";
import {
  EDITOR_SHORTCUT_GROUPS,
  editorKeyAction,
  isModalDialogOpen,
  isTypingTarget,
} from "./shortcuts";
import { EditorStage } from "./stage/EditorStage";
import type { EffectPreviewTarget } from "./effectPreview";
import {
  duplicateCommand,
  removeCommand,
  splitCommand,
  trimEdgeCommand,
} from "./timelineCommands";
import {
  EditorTimeline,
  readTimelineMode,
  readTimelineSnap,
  TIMELINE_SNAP_KEY,
  type TimelineMode,
} from "./timeline/EditorTimeline";
import { clampZoom, type TimelineView } from "./timelineMath";
import { useEditorDoc } from "./useEditorDoc";
import { canvasFor } from "./canvas";
import { CanvasProvider } from "./CanvasContext";
import { AspectPicker } from "./aspect/AspectPicker";
import { useAspectActions } from "./aspect/useAspectActions";
import { useAspectCreatedNotice } from "./aspect/useAspectCreatedNotice";
import { isLabelOnOutroCard } from "./bumper/bumperDoc";
import { BumperStage } from "./bumper/BumperStage";
import { BumperSummary } from "./bumper/BumperSummary";
import { PlayAllStage } from "./bumper/PlayAllStage";
import { usePlayAll } from "./bumper/usePlayAll";
import { useBumperStage } from "./bumper/useBumperStage";
import { CoverStage } from "./cover/CoverStage";
import { useCoverStage } from "./cover/useCoverStage";
import { readSourceLabel } from "./sourceLabel";
import { SplitPicker } from "./split/SplitPicker";
import { useSplitPicker } from "./split/useSplitPicker";
import { NamePicker } from "./names/NamePicker";
import { useNamePicker } from "./names/useNamePicker";
import { useOpenClipEditor } from "./useOpenClipEditor";

export interface ClipEditorProps {
  clipId: string;
}

const WIDE_LIBRARIES: ReadonlySet<EditorCategory> = new Set(["audio", "efek", "gaya", "sampul", "bumper"]);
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

  const editor = useRememberedVolumes(useEditorDoc(clipId, projectMeta));
  const {
    clip,
    isLoading,
    isError,
    doc,
    locked,
    trimPending,
    saveState,
    saveError,
    canUndo,
    canRedo,
    undo,
    redo,
    flushNow,
    retry,
    revertToSaved,
  } = editor;

  const projectQuery = useProjectDetail(clip?.project_id ?? undefined);
  const source = projectQuery.data?.project?.source ?? clip?.source ?? null;
  const sourceLabelText = source?.label_text ?? "";
  const transcriptQuery = useProjectTranscript(clip?.project_id ?? "", Boolean(clip?.project_id));
  const renderQueueQuery = useRenderQueue();
  const fontsQuery = useFonts();
  const hasAssetSticker = Boolean(
    doc?.overlays.some((o) => o.type === "sticker" && o.source?.kind === "asset"),
  );
  const imageAssetsQuery = useImageAssets(hasAssetSticker, true);
  const imageAssetNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const a of imageAssetsQuery.data ?? []) {
      if (a.name) map[a.id] = a.name;
    }
    return map;
  }, [imageAssetsQuery.data]);
  const renderMutation = useRenderClip();
  const [safeArea, setSafeArea] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [copyMusicOpen, setCopyMusicOpen] = useState(false);
  const openCopyMusic = useCallback(() => setCopyMusicOpen(true), []);
  const closeCopyMusic = useCallback(() => setCopyMusicOpen(false), []);
  const [effectPreview, setEffectPreview] = useState<EffectPreviewTarget | null>(null);

  useEffect(() => {
    setShowOriginal(false);
  }, [clipId]);

  useEffect(() => {
    setEffectPreview(null);
  }, [clipId, category]);

  const projectRanges = useMemo(
    () => projectQuery.data?.ranges?.map((r) => [r.start, r.end]),
    [projectQuery.data?.ranges],
  );

  const voiceLoudnessQuery = useVoiceLoudness(clip);
  const gainDb = voiceLoudnessQuery.data?.gain_db ?? 0;
  const quiet = useQuietState(voiceLoudnessQuery, trimPending || editor.piecesUnsaved);
  const targetVoiceLevel = computeVoiceLevel(gainDb, doc?.audio.voice_volume ?? DEFAULT_AUDIO.voice_volume);
  const soundCatalog = useSoundCatalog();

  const playback = useClipPlayback({
    clipId: clip?.id,
    projectId: clip?.project_id ?? "",
    pieces: doc?.pieces ?? clip?.pieces ?? [],
    projectRanges,
    durationSec: editor.ctx.duration,
    autoPlay: false,
    voiceLevel: targetVoiceLevel,
    lockRate: true,
    keepMomentOnTrim: true,
  });

  const editorAudio = useEditorAudio({
    playback,
    audio: doc?.audio ?? DEFAULT_AUDIO,
    clipDuration: editor.ctx.duration,
    gainDb,
    quiet: quiet.parts,
    sounds: soundCatalog,
  });
  const audition = useSoundAudition({
    prefs: playback.prefs,
    clipPlaying: playback.playing,
    pauseClip: playback.pause,
  });
  const coverStage = useCoverStage({
    open: category === "sampul",
    clip,
    cover: doc?.cover ?? null,
    pieces: doc?.pieces ?? [],
    sourceLabelText,
    playing: playback.playing,
    pause: playback.pause,
    flushNow,
  });
  const bumperStage = useBumperStage({
    open: category === "bumper",
    clip,
    bumpers: doc?.bumpers ?? null,
    sourceLabelText,
    prefs: playback.prefs,
    auditioning: audition.playingKey !== null,
    stopAudition: audition.stop,
    playing: playback.playing,
    pause: playback.pause,
    seek: playback.seek,
    flushNow,
  });
  const playAll = usePlayAll({
    clipId,
    bumpers: doc?.bumpers ?? null,
    pieces: doc?.pieces ?? [],
    docRevision: String(editor.docRevision),
    category,
    locked,
    interrupted: coverStage.covering || bumperStage.covering || audition.playingKey !== null,
    playback,
    flushNow,
    onStart: () => {
      // Out of the way, so that no other preview starts to play when this one is over.
      coverStage.stage?.onView("video");
      bumperStage.stage?.onView("video");
      audition.stop();
    },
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
  const playheadStore = useMemo(() => createPlayheadStore(0), []);

  useEffect(() => {
    playheadStore.set(playback.outTime);
  }, [playheadStore, playback.outTime]);

  useEffect(() => {
    const docCur = editor.doc;
    if (!docCur || !selection) return;
    if (selection.kind === "transition") {
      if (selection.index < 1 || !docCur.layout_segments[selection.index]?.transition) {
        setSelection(null);
      }
    } else if (selection.kind === "effect") {
      if (!docCur.effects.some((e) => e.id === selection.id)) {
        setSelection(null);
      }
    } else if (selection.kind === "part") {
      if (!docCur.layout_segments[selection.index]) {
        setSelection(null);
      }
    } else if (selection.kind === "sfx") {
      if (!docCur.audio.sfx.some((s) => s.id === selection.id)) {
        setSelection(null);
      }
    } else if (selection.kind === "music") {
      if (!docCur.audio.music) {
        setSelection(null);
      }
    } else if (selection.kind === "source" && !docCur.source_label_on) {
      setSelection(null);
    }
  }, [editor.doc, selection]);

  const [timelineHeight, setTimelineHeight] = useState(DEFAULT_TIMELINE_H);
  const [timelineMode, setTimelineMode] = useState<TimelineMode>(() => readTimelineMode());
  const [snapEnabled, setSnapEnabled] = useState<boolean>(() => readTimelineSnap());
  const handleSnapEnabled = useCallback((next: boolean) => {
    setSnapEnabled(next);
    try {
      localStorage.setItem(TIMELINE_SNAP_KEY, next ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  }, []);
  const [timelineView, setTimelineView] = useState<TimelineView>({
    pxPerSec: 40,
    scrollLeft: 0,
    width: 800,
  });
  const [libraryDrawerOpen, setLibraryDrawerOpen] = useState(false);
  const [propsDrawerOpen, setPropsDrawerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsBtnRef = useRef<HTMLButtonElement>(null);
  const shortcutsPanelRef = useRef<HTMLDivElement>(null);
  const wasShortcutsOpenRef = useRef(false);

  useEffect(() => {
    if (shortcutsOpen) {
      shortcutsPanelRef.current?.focus();
    } else if (wasShortcutsOpenRef.current) {
      shortcutsBtnRef.current?.focus();
    }
    wasShortcutsOpenRef.current = shortcutsOpen;
  }, [shortcutsOpen]);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [trimError, setTrimError] = useState<string | null>(null);

  const projectStyle = useMemo(
    () => (projectQuery.data?.project?.style ?? {}) as Record<string, unknown>,
    [projectQuery.data?.project?.style],
  );
  const sentences = useMemo(
    () => transcriptQuery.data?.sentences ?? [],
    [transcriptQuery.data?.sentences],
  );
  const handleLibraryCategory = useCallback(
    (cat: EditorCategory) => {
      setCategory(cat);
      if (isNarrow) setLibraryDrawerOpen(true);
    },
    [isNarrow, searchParams],
  );
  const handleToggleSafeArea = useCallback(() => setSafeArea((v) => !v), []);
  const getFrameSource = useCallback(() => playback.videoRef.current, [playback.videoRef]);
  const handleOpenStyle = useCallback(() => {
    setCategory("gaya");
    if (isNarrow) setLibraryDrawerOpen(true);
  }, [isNarrow, searchParams]);

  const handleTimelineTrim = useCallback(async (pieces: ClipPiece[]) => {
    setTrimError(null);
    const res = await editor.trim(pieces);
    if (res.status === "failed") {
      const msg = res.message.trim();
      setTrimError(
        msg.startsWith("Gagal memangkas klip")
          ? `${msg.replace(/\.$/, "")}. Batas klip tidak berubah.`
          : `Gagal memangkas klip: ${msg}. Batas klip tidak berubah.`,
      );
    }
    return res;
  }, [editor]);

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
      if (isTypingTarget(e.target) || isModalDialogOpen()) return;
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
        case "pause":
          playback.pause();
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
            const removeAct = removeCommand(selection);
            if (removeAct) {
              editor.dispatch(removeAct);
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
        case "split": {
          if (locked || trimPending || !doc) break;
          const newId =
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          const act = splitCommand(selection, doc, editor.ctx, playback.outTime, newId);
          if (act) editor.dispatch(act);
          break;
        }
        case "trimStart":
        case "trimEnd": {
          if (locked || trimPending || !doc || !clip) break;
          const edge = action === "trimStart" ? "start" : "end";
          const res = trimEdgeCommand(
            edge,
            selection,
            doc,
            editor.ctx,
            playback.outTime,
            clip.project_id ?? "",
          );
          if (!res) break;
          if ("action" in res) {
            editor.dispatch(res.action);
          } else {
            void handleTimelineTrim(res.pieces);
          }
          break;
        }
        case "duplicate": {
          if (locked || trimPending || !doc) break;
          const newId =
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          const act = duplicateCommand(selection, doc, editor.ctx, newId);
          if (act) {
            editor.dispatch(act);
            if (act.type === "duplicateOverlay") {
              setSelection({ kind: "overlay", id: newId });
            } else if (act.type === "duplicateZoom") {
              setSelection({ kind: "effect", id: newId });
            } else if (act.type === "duplicateSfx") {
              setSelection({ kind: "sfx", id: newId });
            }
          }
          break;
        }
        case "magnet":
          handleSnapEnabled(!snapEnabled);
          break;
        case "zoomIn":
          setTimelineView((v) => ({
            ...v,
            pxPerSec: clampZoom(v.pxPerSec * 1.25, editor.ctx.duration, v.width),
          }));
          break;
        case "zoomOut":
          setTimelineView((v) => ({
            ...v,
            pxPerSec: clampZoom(v.pxPerSec * 0.8, editor.ctx.duration, v.width),
          }));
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
  }, [playback, locked, trimPending, selection, editor, shortcutsOpen, doc, clip, snapEnabled]);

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

  const aspectActions = useAspectActions({
    clipId: clip?.id ?? clipId,
    locked,
    flushNow,
    dispatch: editor.dispatch,
  });
  const openClipEditor = useOpenClipEditor({ clipId: clip?.id ?? clipId, locked, flushNow });
  useAspectCreatedNotice({ clipId: clip?.id ?? clipId, created: aspectActions.created, locked, flushNow });

  const docRef = useRef(doc);
  docRef.current = doc;
  const keywords = useKeywordStyle({
    clipId, docRef, ctx: editor.ctx, blocked: locked || trimPending, dispatch: editor.dispatch,
  });
  // The server cuts its pictures from the saved pieces.
  const { open: openSplit, picker: splitPicker } = useSplitPicker({
    clipId, doc, blocked: locked || trimPending || editor.piecesUnsaved,
    dispatch: editor.dispatch, onSelect: setSelection, pause: playback.pause,
  });
  const { open: openNames, picker: namePicker } = useNamePicker({
    clipId, doc, blocked: locked || trimPending || editor.piecesUnsaved,
    dispatch: editor.dispatch, pause: playback.pause,
  });

  if (isLoading) {
    return (
      <div className="theme-dark editor-root editor-empty">
        <LoadingRule label="Memuat editor klip..." />
      </div>
    );
  }

  const labelTiming = readSourceLabel(doc?.style ?? {}, projectStyle).timing;
  const clipLabelText = isLabelOnOutroCard(labelTiming, doc?.bumpers ?? null) ? "" : sourceLabelText;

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

  const outputCanvas = canvasFor(doc.aspect);
  const song = doc.audio.music ? soundCatalog.find(soundKeyOf("music", doc.audio.music.asset_id)) : null;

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
            ref={shortcutsBtnRef}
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

      {renderError ? (
        <div className="editor-banner is-error" role="alert">
          {renderError}
        </div>
      ) : null}

      {trimError ? (
        <div className="editor-banner is-error" role="alert">
          {trimError}
        </div>
      ) : null}

      <div className={`editor-workspace${WIDE_LIBRARIES.has(category) ? " is-library-wide" : ""}`}>
        <aside
          className={`editor-library${isNarrow ? " is-drawer" : ""}${
            isNarrow && libraryDrawerOpen ? " is-open" : ""
          }`}
          aria-label="Pustaka editor"
        >
          <EditorLibrary
            category={category}
            onCategory={handleLibraryCategory}
            clipId={clip.id}
            projectId={clip.project_id}
            source={source}
            doc={doc}
            ctx={editor.ctx}
            locked={locked || trimPending}
            playerTime={playback.outTime}
            playerPlaying={playback.playing}
            selection={selection}
            onSelect={setSelection}
            seek={seek}
            dispatch={editor.dispatch}
            keywords={keywords}
            preview={editor.preview}
            commit={editor.commit}
            projectStyle={projectStyle}
            getFrameSource={getFrameSource}
            onShowOriginal={setShowOriginal}
            onPreviewEffect={setEffectPreview}
            sounds={soundCatalog}
            audition={audition}
            cover={coverStage.link}
            bumper={bumperStage.link}
            onOpenSplit={openSplit}
            onOpenNames={openNames}
          />
        </aside>

        <main className="editor-stage" aria-label="Pratinjau klip">
          {coverStage.stage ? <CoverStage {...coverStage.stage} /> : null}
          {bumperStage.stage ? <BumperStage {...bumperStage.stage} /> : null}
          {playAll.stage ? <PlayAllStage {...playAll.stage} /> : null}
          <div
            className="cover-underlay"
            inert={coverStage.covering || bumperStage.covering || (playAll.stage?.showing ?? null) !== null}
          >
            <CanvasProvider value={outputCanvas}>
              <EditorStage
                clipId={clip.id}
                docRevision={`${editor.docRevision}:${clipLabelText}`}
                sourceLabelText={clipLabelText}
                flushNow={flushNow}
                doc={doc}
                ctx={editor.ctx}
                playback={playback}
                fonts={fontsQuery.data}
                selection={selection}
                onSelect={setSelection}
                safeArea={safeArea}
                onToggleSafeArea={handleToggleSafeArea}
                stageActions={
                  <AspectPicker
                    clipId={clip.id}
                    members={clip.group.members}
                    onOpenClip={openClipEditor}
                    doc={doc}
                    ctx={editor.ctx}
                    playerTime={playback.outTime}
                    effectiveStyle={doc.style}
                    fonts={fontsQuery.data}
                    getFrameSource={getFrameSource}
                    sourceSize={playback.sourceSize}
                    locked={locked}
                    trimPending={trimPending}
                    onChange={aspectActions.change}
                    onDuplicate={aspectActions.duplicate}
                    duplicating={aspectActions.duplicating}
                    error={aspectActions.error}
                    onClearError={aspectActions.clearError}
                  />
                }
                dispatch={editor.dispatch}
                preview={editor.preview}
                commit={editor.commit}
                cancel={editor.cancel}
                locked={locked}
                trimPending={trimPending}
                showOriginal={showOriginal}
                projectStyle={projectStyle}
                effectPreview={effectPreview}
              />
            </CanvasProvider>
          </div>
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
            playheadStore={playheadStore}
            onSeek={playback.seek}
            locked={locked}
            trimPending={trimPending}
            selection={selection}
            onSelect={setSelection}
            dispatch={editor.dispatch}
            keywords={keywords}
            preview={editor.preview}
            commit={editor.commit}
            trim={editor.trim}
            sentences={sentences}
            sourceDuration={
              projectQuery.data?.project?.duration_sec ??
              transcriptQuery.data?.duration ??
              null
            }
            sourceSize={playback.sourceSize}
            outputCanvas={outputCanvas}
            projectMinSec={projectQuery.data?.project?.min_clip_sec ?? null}
            projectMaxSec={projectQuery.data?.project?.max_clip_sec ?? null}
            projectStyle={projectStyle}
            sourceLabelText={sourceLabelText}
            onOpenStyle={handleOpenStyle}
            onCopyMusic={openCopyMusic}
            sounds={soundCatalog}
            editorAudio={editorAudio}
            quiet={quiet}
            audition={audition}
            voiceLoudnessError={voiceLoudnessQuery.isError}
            onRetryVoiceLoudness={quiet.retry}
            onOpenSplit={openSplit}
            onOpenNames={openNames}
          />
        </aside>
      </div>

      <BumperSummary clipS={editor.ctx.duration} bumpers={doc.bumpers} playAll={playAll} />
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
            sourceLabelText={clipLabelText}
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
            locked={locked || trimPending}
            trimPending={trimPending}
            preview={editor.preview}
            commit={editor.commit}
            cancel={editor.cancel}
            dispatch={editor.dispatch}
            trim={handleTimelineTrim}
            sentences={sentences}
            sourceDuration={
              projectQuery.data?.project?.duration_sec ??
              transcriptQuery.data?.duration ??
              null
            }
            imageAssetNames={imageAssetNames}
            projectRanges={projectRanges}
            projectId={clip.project_id ?? ""}
            snapEnabled={snapEnabled}
            onSnapEnabled={handleSnapEnabled}
            sounds={soundCatalog}
            editorAudio={editorAudio}
            quiet={quiet.parts}
          />
        </section>
      </div>

      <CopyMusic
        open={copyMusicOpen}
        onClose={closeCopyMusic}
        clipId={clip.id}
        projectId={clip.project_id}
        audio={doc.audio}
        songName={song?.name ?? "Musik"}
      />

      {splitPicker ? (
        <SplitPicker
          key={splitPicker.key}
          clipId={clip.id}
          pieces={doc.pieces}
          segment={splitPicker.segment}
          segments={doc.layout_segments}
          at={splitPicker.at}
          outputCanvas={outputCanvas}
          onApply={splitPicker.onApply}
          onClose={splitPicker.onClose}
        />
      ) : null}
      {namePicker ? (
        <NamePicker
          key={namePicker.key} clipId={clip.id} projectId={clip.project_id} pieces={doc.pieces}
          segment={namePicker.segment} segments={doc.layout_segments} at={namePicker.at}
          outputCanvas={outputCanvas} onApply={namePicker.onApply} onClose={namePicker.onClose}
        />
      ) : null}

      {shortcutsOpen ? (
        <div
          ref={shortcutsPanelRef}
          tabIndex={-1}
          className="editor-shortcuts-panel"
          role="dialog"
          aria-label="Daftar pintasan"
        >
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
