import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ClipPiece, type ClipWithStyleOut, useClip } from "../api/clips";
import { useProjectDetail } from "../api/projects";
import { normalizeClipPieces } from "../lib/clipPreview";
import { clipDurationSec } from "../lib/clipTrim";
import { parseLayoutSegments, pieceBoundaries } from "../lib/layoutEdit";
import { useClipSaveQueue } from "../lib/useClipSaveQueue";
import type { ClipAudio } from "./audio/clipAudio";
import { renderLock } from "./audio/copyTargets";
import { rebaseAudio, rebaseHistoryAudio } from "./audio/rebaseAudio";
import { clipCaptionLanguage, readLanguageMode } from "./captionLanguage";
import {
  deepEqual,
  diffDocToPatch,
  docFromClip,
  reduceDoc,
  type DocContext,
  type EditAction,
  type EditDoc,
} from "./doc";
import {
  emptyHistory,
  pushHistory,
  redoHistory,
  undoHistory,
  type History,
} from "./history";
import { useNotice } from "../components/notice/NoticeProvider";

export const AUTOSAVE_MS = 800;

export type SaveState = "saved" | "saving" | "error";

export type TrimResult =
  | { status: "ok" | "skipped" }
  | { status: "failed"; message: string };

export interface UseEditorDocResult {
  clip: ClipWithStyleOut | undefined;
  isLoading: boolean;
  isError: boolean;
  doc: EditDoc | null;
  docRevision: number;
  ctx: DocContext;
  locked: boolean;
  trimPending: boolean;
  /** The pieces on screen are not the saved ones yet, for example after undoing a trim. */
  piecesUnsaved: boolean;
  saveState: SaveState;
  saveError: string | null;
  canUndo: boolean;
  canRedo: boolean;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
  cancel: () => void;
  undo: () => void;
  redo: () => void;
  trim: (pieces: ClipPiece[]) => Promise<TrimResult>;
  flushNow: () => Promise<boolean>;
  retry: () => void;
  revertToSaved: () => void;
  isDirty: boolean;
}

function isClipLocked(clip: ClipWithStyleOut | undefined): boolean {
  return clip !== undefined && renderLock(clip) !== null;
}

function piecesEqual(a: ClipPiece[], b: ClipPiece[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].project_id !== b[i].project_id ||
      a[i].start !== b[i].start ||
      a[i].end !== b[i].end
    ) {
      return false;
    }
  }
  return true;
}

/** `ctxExtra.language` is the language spoken in the video. */
export function useEditorDoc(
  clipId: string,
  ctxExtra: { language: string | null; hasFacecam: boolean },
): UseEditorDocResult {
  const [pollLocked, setPollLocked] = useState(false);
  const clipQuery = useClip(clipId, {
    refetchInterval: pollLocked ? 3000 : false,
  });
  const clip = clipQuery.data;
  const locked = isClipLocked(clip);

  useEffect(() => {
    setPollLocked(locked);
  }, [locked]);

  const { enqueue, pending, trimPending, error: saveError } = useClipSaveQueue(clipId);

  const [docState, setDocState] = useState<EditDoc | null>(null);
  const [docRevision, setDocRevision] = useState(0);
  const [baseDocState, setBaseDocState] = useState<EditDoc | null>(null);
  const [historyState, setHistoryState] = useState<History>(() => emptyHistory());
  const [pendingDebounce, setPendingDebounce] = useState(false);
  const [trimLock, setTrimLock] = useState(false);
  const [trimCheckTick, setTrimCheckTick] = useState(0);
  const { pushNotice } = useNotice();

  const initializedClipIdRef = useRef<string | null>(null);
  const prevLockedRef = useRef(false);
  const baseDocRef = useRef<EditDoc | null>(null);
  const docRef = useRef<EditDoc | null>(null);
  const historyRef = useRef<History>(emptyHistory());
  const gestureStartDocRef = useRef<EditDoc | null>(null);
  const commitVersionRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockedRef = useRef(locked);
  const trimPendingRef = useRef(trimPending);
  const trimWaiterRef = useRef<((msg: string) => void) | null>(null);

  lockedRef.current = locked;
  trimPendingRef.current = trimPending || trimLock;

  useEffect(() => {
    if (!pending && trimWaiterRef.current) {
      const resolve = trimWaiterRef.current;
      trimWaiterRef.current = null;
      resolve(saveError || "Gagal memangkas klip.");
    }
  }, [pending, saveError, trimCheckTick]);

  useEffect(() => {
    return () => {
      if (trimWaiterRef.current) {
        trimWaiterRef.current("Gagal memangkas klip.");
        trimWaiterRef.current = null;
      }
    };
  }, []);

  const readLatestSaveError = useCallback(
    () =>
      new Promise<string>((resolve) => {
        trimWaiterRef.current = resolve;
        setTrimCheckTick((n) => n + 1);
      }),
    [],
  );

  const projectQuery = useProjectDetail(clip?.project_id ?? undefined);
  const targetLanguage = projectQuery.data?.project?.target_language ?? null;
  const projectStyle = projectQuery.data?.project?.style;
  const languageMode = readLanguageMode(docState?.style);

  const ctx = useMemo<DocContext>(() => {
    const pieces = docState?.pieces ?? clip?.pieces ?? [];
    const projectId = clip?.project_id ?? "";
    const normalized = normalizeClipPieces(pieces, projectId);
    const duration = clipDurationSec(normalized);
    const boundaries = pieceBoundaries(normalized);
    const autoLayout = clip?.auto_layout_segments
      ? parseLayoutSegments(clip.auto_layout_segments)
      : null;
    const captionLanguages = { source: ctxExtra.language, target: targetLanguage };
    return {
      duration,
      language: clipCaptionLanguage(languageMode, captionLanguages),
      captionLanguages,
      projectStyle,
      boundaries,
      hasFacecam: ctxExtra.hasFacecam,
      autoLayout,
    };
  }, [
    docState?.pieces,
    clip?.pieces,
    clip?.project_id,
    clip?.auto_layout_segments,
    ctxExtra.language,
    ctxExtra.hasFacecam,
    targetLanguage,
    projectStyle,
    languageMode,
  ]);

  const ctxRef = useRef<DocContext>(ctx);
  ctxRef.current = ctx;

  // "Pakai di klip lain" can write this clip's audio while it is open. Without this, the next edit
  // of anything would send the old audio back and silently remove the music.
  const adoptOutsideAudio = useCallback((previous: ClipAudio, next: ClipAudio) => {
    const current = docRef.current;
    if (!current || deepEqual(previous, next)) return;
    const rebased = rebaseAudio(current, previous, next);
    if (rebased === current) return;
    const gestureStart = gestureStartDocRef.current;
    if (gestureStart) {
      gestureStartDocRef.current =
        gestureStart === current ? rebased : rebaseAudio(gestureStart, previous, next);
    }
    docRef.current = rebased;
    historyRef.current = rebaseHistoryAudio(historyRef.current, previous, next);
    setDocState(rebased);
    setDocRevision((r) => r + 1);
    setHistoryState(historyRef.current);
  }, []);

  // Sync incoming clip data from React Query
  useEffect(() => {
    if (!clip) return;
    const nextBaseDoc = docFromClip(clip);
    const previousBase = baseDocRef.current;
    baseDocRef.current = nextBaseDoc;
    setBaseDocState(nextBaseDoc);

    const nowLocked = isClipLocked(clip);
    const isFirstForClip = initializedClipIdRef.current !== clip.id;
    const lockJustEnded = prevLockedRef.current && !nowLocked;

    if (isFirstForClip || lockJustEnded) {
      initializedClipIdRef.current = clip.id;
      docRef.current = nextBaseDoc;
      historyRef.current = emptyHistory();
      gestureStartDocRef.current = null;
      setDocState(nextBaseDoc);
      setDocRevision((r) => r + 1);
      setHistoryState(historyRef.current);
    } else if (previousBase) {
      adoptOutsideAudio(previousBase.audio, nextBaseDoc.audio);
    }
    prevLockedRef.current = nowLocked;
  }, [clip, adoptOutsideAudio]);

  const enqueueSave = useCallback(async (): Promise<boolean> => {
    if (lockedRef.current) return false;
    let sentVersion = commitVersionRef.current;
    let hadPatch = false;
    const updated = await enqueue((latest) => {
      const base = baseDocRef.current ?? docFromClip(latest);
      const current = gestureStartDocRef.current ?? docRef.current;
      if (!current) return null;
      const patch = diffDocToPatch(base, current);
      if (!patch) return null;
      hadPatch = true;
      sentVersion = commitVersionRef.current;
      return patch;
    });
    if (updated) {
      const nextBaseDoc = docFromClip(updated);
      baseDocRef.current = nextBaseDoc;
      setBaseDocState(nextBaseDoc);
      if (
        gestureStartDocRef.current === null &&
        commitVersionRef.current === sentVersion
      ) {
        docRef.current = nextBaseDoc;
        setDocState(nextBaseDoc);
      }
      return true;
    }
    return !hadPatch;
  }, [enqueue]);

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setPendingDebounce(false);
  }, []);

  const scheduleAutosave = useCallback(() => {
    if (
      baseDocRef.current &&
      docRef.current &&
      diffDocToPatch(baseDocRef.current, docRef.current) === null
    ) {
      clearDebounce();
      return;
    }
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
    }
    setPendingDebounce(true);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      setPendingDebounce(false);
      void enqueueSave();
    }, AUTOSAVE_MS);
  }, [clearDebounce, enqueueSave]);

  // Flush pending debounced edit on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        if (!lockedRef.current) {
          void enqueueSave();
        }
      }
    };
  }, [enqueueSave]);

  const preview = useCallback((action: EditAction) => {
    if (lockedRef.current || trimPendingRef.current) return;
    const current = docRef.current;
    if (!current) return;
    if (gestureStartDocRef.current === null) {
      gestureStartDocRef.current = current;
    }
    const next = reduceDoc(current, action, ctxRef.current);
    if (next !== current) {
      docRef.current = next;
      setDocState(next);
    }
  }, []);

  const cancel = useCallback(() => {
    if (gestureStartDocRef.current !== null) {
      docRef.current = gestureStartDocRef.current;
      gestureStartDocRef.current = null;
      setDocState(docRef.current);
    }
  }, []);

  const commit = useCallback(() => {
    if (lockedRef.current || trimPendingRef.current) return;
    const before = gestureStartDocRef.current;
    gestureStartDocRef.current = null;
    if (before === null || before === docRef.current) return;
    historyRef.current = pushHistory(historyRef.current, before);
    commitVersionRef.current += 1;
    setDocRevision((r) => r + 1);
    setHistoryState(historyRef.current);
    scheduleAutosave();
  }, [scheduleAutosave]);

  const dispatch = useCallback(
    (action: EditAction) => {
      if (lockedRef.current || trimPendingRef.current) return;
      const current = docRef.current;
      if (!current) return;
      const before = gestureStartDocRef.current ?? current;
      gestureStartDocRef.current = null;
      const next = reduceDoc(current, action, ctxRef.current);
      if (next === before) return;
      docRef.current = next;
      historyRef.current = pushHistory(historyRef.current, before);
      commitVersionRef.current += 1;
      setDocState(next);
      setDocRevision((r) => r + 1);
      setHistoryState(historyRef.current);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const applyHistoryStep = useCallback(
    (res: { history: History; doc: EditDoc } | null, isUndo: boolean) => {
      if (!res) return;
      gestureStartDocRef.current = null;
      historyRef.current = res.history;
      docRef.current = res.doc;
      commitVersionRef.current += 1;
      setHistoryState(res.history);
      setDocState(res.doc);
      setDocRevision((r) => r + 1);

      const base = baseDocRef.current;
      if (base && !piecesEqual(base.pieces, res.doc.pieces)) {
        clearDebounce();
        if (isUndo) {
          pushNotice({ message: "Pangkas diurungkan. Beberapa baris subtitel kini bertanda disunting." });
        }
        void enqueueSave();
      } else {
        scheduleAutosave();
      }
    },
    [clearDebounce, enqueueSave, pushNotice, scheduleAutosave],
  );

  const undo = useCallback(() => {
    commit(); // a change still being previewed is a step of its own, not part of the one before it
    if (lockedRef.current || trimPendingRef.current || !docRef.current) return;
    applyHistoryStep(undoHistory(historyRef.current, docRef.current), true);
  }, [applyHistoryStep, commit]);

  const redo = useCallback(() => {
    commit();
    if (lockedRef.current || trimPendingRef.current || !docRef.current) return;
    applyHistoryStep(redoHistory(historyRef.current, docRef.current), false);
  }, [applyHistoryStep, commit]);

  const trim = useCallback(
    async (pieces: ClipPiece[]): Promise<TrimResult> => {
      if (lockedRef.current || trimPendingRef.current || !docRef.current) {
        return { status: "skipped" };
      }
      if (baseDocRef.current && piecesEqual(baseDocRef.current.pieces, pieces)) {
        return { status: "skipped" };
      }
      trimPendingRef.current = true;
      setTrimLock(true);
      try {
        clearDebounce();
        if (baseDocRef.current && diffDocToPatch(baseDocRef.current, docRef.current)) {
          const flushOk = await enqueueSave();
          if (!flushOk) {
            return {
              status: "failed",
              message: await readLatestSaveError(),
            };
          }
        }
        const beforeDoc = docRef.current;
        if (!beforeDoc) return { status: "skipped" };
        const updated = await enqueue(() => ({ pieces }), { kind: "trim" });
        if (updated) {
          const nextDoc = docFromClip(updated);
          historyRef.current = pushHistory(historyRef.current, beforeDoc);
          baseDocRef.current = nextDoc;
          docRef.current = nextDoc;
          commitVersionRef.current += 1;
          setHistoryState(historyRef.current);
          setBaseDocState(nextDoc);
          setDocState(nextDoc);
          setDocRevision((r) => r + 1);
          return { status: "ok" };
        }
        return {
          status: "failed",
          message: await readLatestSaveError(),
        };
      } finally {
        trimPendingRef.current = false;
        setTrimLock(false);
      }
    },
    [clearDebounce, enqueue, enqueueSave, readLatestSaveError],
  );

  const flushNow = useCallback(async (): Promise<boolean> => {
    if (lockedRef.current) return false;
    clearDebounce();
    return enqueueSave();
  }, [clearDebounce, enqueueSave]);

  const retry = useCallback(() => {
    if (lockedRef.current) return;
    clearDebounce();
    void enqueueSave();
  }, [clearDebounce, enqueueSave]);

  const revertToSaved = useCallback(() => {
    if (!baseDocRef.current) return;
    dispatch({ type: "replaceDoc", doc: baseDocRef.current });
  }, [dispatch]);

  const piecesUnsaved = Boolean(docState && baseDocState && !piecesEqual(baseDocState.pieces, docState.pieces));

  const isDirty = useMemo(() => {
    if (!docState || !baseDocState) return false;
    return diffDocToPatch(baseDocState, docState) !== null;
  }, [docState, baseDocState]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const visibleSaveError = saveError && isDirty ? saveError : null;
  const saveState: SaveState = visibleSaveError
    ? "error"
    : pending || pendingDebounce
      ? "saving"
      : "saved";

  return {
    clip,
    isLoading: clipQuery.isLoading,
    isError: clipQuery.isError,
    doc: docState,
    docRevision,
    ctx,
    locked,
    trimPending: trimPending || trimLock,
    saveState,
    saveError: visibleSaveError,
    canUndo: historyState.past.length > 0,
    canRedo: historyState.future.length > 0,
    dispatch,
    preview,
    commit,
    cancel,
    undo,
    redo,
    trim,
    flushNow,
    retry,
    revertToSaved,
    isDirty,
    piecesUnsaved,
  };
}
