import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getClipPreviewStatus, requestClipPreview } from "../../api/clips";
import { isTypingTarget } from "../shortcuts";

export const PREVIEW_DWELL_MS = 700;
export const PREVIEW_MOVE_TOLERANCE_PX = 4;
export const PREVIEW_POLL_MS = 400;
export const PREVIEW_ERROR_MS = 3000;
const UNSAVED_PREVIEW_MESSAGE = "Perubahan belum tersimpan, pratinjau tidak dibuat.";

export interface UseRenderPreviewOptions {
  clipId: string;
  docRevision: number | string;
  locked: boolean;
  flushNow: () => Promise<boolean>;
  outTime: number;
  playing: boolean;
  blocked: boolean;
}

export interface RenderPreviewView {
  visible: boolean;
  url: string | null;
  startAt: number;
  progress: number | null;
  message: string | null;
}

const EMPTY_VIEW: RenderPreviewView = {
  visible: false,
  url: null,
  startAt: 0,
  progress: null,
  message: null,
};

interface CachedPreview {
  clipId: string;
  revision: number | string;
  window_start: number;
  window_end: number;
  url: string;
}

export function useRenderPreview(opts: UseRenderPreviewOptions): {
  onPointerMove: (e: PointerEvent | React.PointerEvent) => void;
  onPointerLeave: () => void;
  hide: () => void;
  view: RenderPreviewView;
} {
  const [view, setView] = useState<RenderPreviewView>(EMPTY_VIEW);

  const optsRef = useRef(opts);
  optsRef.current = opts;

  const anchorRef = useRef<{ x: number; y: number } | null>(null);
  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reqSeqRef = useRef(0);
  const viewActiveRef = useRef(false);
  const hasMessageRef = useRef(false);
  const cacheRef = useRef<CachedPreview | null>(null);
  const unmountedRef = useRef(false);

  const prevRevisionRef = useRef(opts.docRevision);
  const prevOutTimeRef = useRef(opts.outTime);
  const prevClipIdRef = useRef(opts.clipId);

  const clearDwellTimer = useCallback(() => {
    if (dwellTimerRef.current !== null) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  }, []);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const clearErrorTimer = useCallback(() => {
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  }, []);

  const commitView = useCallback((next: RenderPreviewView) => {
    if (unmountedRef.current) return;
    viewActiveRef.current = next.visible || next.progress !== null;
    hasMessageRef.current = next.message !== null;
    setView(next);
  }, []);

  const showError = useCallback(
    (message: string) => {
      if (unmountedRef.current) return;
      clearErrorTimer();
      commitView({ visible: false, url: null, startAt: 0, progress: null, message });
      errorTimerRef.current = setTimeout(() => {
        errorTimerRef.current = null;
        if (unmountedRef.current) return;
        setView((prev) => {
          if (prev.message !== message) return prev;
          viewActiveRef.current = false;
          hasMessageRef.current = false;
          return EMPTY_VIEW;
        });
      }, PREVIEW_ERROR_MS);
    },
    [clearErrorTimer, commitView],
  );

  const hideActiveOnly = useCallback(() => {
    reqSeqRef.current += 1;
    clearPollTimer();
    if (viewActiveRef.current) {
      commitView(EMPTY_VIEW);
    }
  }, [clearPollTimer, commitView]);

  const hide = useCallback(() => {
    clearDwellTimer();
    clearPollTimer();
    clearErrorTimer();
    anchorRef.current = null;
    reqSeqRef.current += 1;
    if (viewActiveRef.current || hasMessageRef.current) {
      commitView(EMPTY_VIEW);
    }
  }, [clearDwellTimer, clearErrorTimer, clearPollTimer, commitView]);

  const isUnavailableNow = useCallback((): boolean => {
    const cur = optsRef.current;
    if (!cur.clipId || cur.blocked || cur.playing) return true;
    if (typeof document !== "undefined" && isTypingTarget(document.activeElement)) return true;
    return false;
  }, []);

  const triggerPreview = useCallback(async () => {
    dwellTimerRef.current = null;
    if (unmountedRef.current || isUnavailableNow()) return;

    const { clipId, docRevision, locked, flushNow, outTime } = optsRef.current;
    const reqId = ++reqSeqRef.current;
    const cached = cacheRef.current;
    if (
      cached &&
      cached.clipId === clipId &&
      cached.revision === docRevision &&
      outTime >= cached.window_start &&
      outTime < cached.window_end
    ) {
      commitView({
        visible: true,
        url: cached.url,
        startAt: Math.max(0, outTime - cached.window_start),
        progress: null,
        message: null,
      });
      return;
    }

    const isStale = () => {
      if (unmountedRef.current || reqSeqRef.current !== reqId) return true;
      const cur = optsRef.current;
      if (
        cur.clipId !== clipId ||
        cur.docRevision !== docRevision ||
        cur.outTime !== outTime ||
        cur.blocked ||
        cur.playing
      ) {
        return true;
      }
      if (typeof document !== "undefined" && isTypingTarget(document.activeElement)) return true;
      return false;
    };

    if (!locked) {
      let saved = false;
      try {
        saved = await flushNow();
      } catch {
        saved = false;
      }
      if (isStale()) return;
      if (!saved) {
        showError(UNSAVED_PREVIEW_MESSAGE);
        return;
      }
    }

    let initial;
    try {
      initial = await requestClipPreview(clipId, outTime);
    } catch (err) {
      if (isStale()) return;
      showError(err instanceof Error && err.message ? err.message : "Pratinjau tidak tersedia.");
      return;
    }
    if (isStale()) return;

    const videoUrl = initial.url ?? `/api/clips/${clipId}/preview/${initial.key}/video`;
    const applyReady = () => {
      cacheRef.current = {
        clipId,
        revision: docRevision,
        window_start: initial.window_start,
        window_end: initial.window_end,
        url: videoUrl,
      };
      commitView({
        visible: true,
        url: videoUrl,
        startAt: Math.max(0, outTime - initial.window_start),
        progress: null,
        message: null,
      });
    };

    if (initial.state === "ready") {
      applyReady();
      return;
    }
    if (initial.state === "failed") {
      showError(initial.message || "Pratinjau gagal dibuat.");
      return;
    }
    if (initial.state === "cancelled") {
      commitView(EMPTY_VIEW);
      return;
    }

    clearErrorTimer();
    commitView({
      visible: false,
      url: null,
      startAt: 0,
      progress: initial.progress ?? 0,
      message: null,
    });

    const poll = async () => {
      pollTimerRef.current = null;
      if (isStale()) return;
      let st;
      try {
        st = await getClipPreviewStatus(clipId, initial.key);
      } catch (err) {
        if (isStale()) return;
        showError(err instanceof Error && err.message ? err.message : "Pratinjau tidak tersedia.");
        return;
      }
      if (isStale()) return;

      if (st.state === "ready") {
        applyReady();
        return;
      }
      if (st.state === "failed") {
        showError(st.message || "Pratinjau gagal dibuat.");
        return;
      }
      if (st.state === "cancelled") {
        commitView(EMPTY_VIEW);
        return;
      }

      commitView({
        visible: false,
        url: null,
        startAt: 0,
        progress: st.progress ?? 0,
        message: null,
      });
      pollTimerRef.current = setTimeout(() => {
        void poll();
      }, PREVIEW_POLL_MS);
    };

    clearPollTimer();
    pollTimerRef.current = setTimeout(() => {
      void poll();
    }, PREVIEW_POLL_MS);
  }, [clearErrorTimer, clearPollTimer, commitView, isUnavailableNow, showError]);

  const scheduleDwell = useCallback(() => {
    clearDwellTimer();
    dwellTimerRef.current = setTimeout(() => {
      void triggerPreview();
    }, PREVIEW_DWELL_MS);
  }, [clearDwellTimer, triggerPreview]);

  const onPointerMove = useCallback(
    (e: PointerEvent | React.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      if (e.buttons !== 0 || isUnavailableNow()) {
        hide();
        return;
      }
      const x = e.clientX;
      const y = e.clientY;
      const anchor = anchorRef.current;

      if (viewActiveRef.current) {
        if (anchor && Math.hypot(x - anchor.x, y - anchor.y) <= PREVIEW_MOVE_TOLERANCE_PX) {
          return;
        }
        hideActiveOnly();
        anchorRef.current = { x, y };
        scheduleDwell();
        return;
      }

      if (anchor !== null && Math.hypot(x - anchor.x, y - anchor.y) <= PREVIEW_MOVE_TOLERANCE_PX) {
        return;
      }
      if (anchor !== null) {
        hideActiveOnly();
      }
      anchorRef.current = { x, y };
      scheduleDwell();
    },
    [hide, hideActiveOnly, isUnavailableNow, scheduleDwell],
  );

  const onPointerLeave = useCallback(() => {
    hide();
  }, [hide]);

  useEffect(() => {
    if (opts.blocked || opts.playing || !opts.clipId) {
      hide();
    }
  }, [opts.blocked, opts.playing, opts.clipId, hide]);

  useEffect(() => {
    if (prevClipIdRef.current !== opts.clipId) {
      prevClipIdRef.current = opts.clipId;
      cacheRef.current = null;
      hide();
    }
  }, [opts.clipId, hide]);

  useEffect(() => {
    if (prevRevisionRef.current !== opts.docRevision) {
      prevRevisionRef.current = opts.docRevision;
      hide();
    }
  }, [opts.docRevision, hide]);

  useEffect(() => {
    if (prevOutTimeRef.current !== opts.outTime) {
      prevOutTimeRef.current = opts.outTime;
      hide();
    }
  }, [opts.outTime, hide]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onGlobalHide = () => hide();
    window.addEventListener("pointerdown", onGlobalHide);
    window.addEventListener("keydown", onGlobalHide);
    window.addEventListener("blur", onGlobalHide);
    return () => {
      window.removeEventListener("pointerdown", onGlobalHide);
      window.removeEventListener("keydown", onGlobalHide);
      window.removeEventListener("blur", onGlobalHide);
    };
  }, [hide]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      reqSeqRef.current += 1;
      clearDwellTimer();
      clearPollTimer();
      clearErrorTimer();
    };
  }, [clearDwellTimer, clearErrorTimer, clearPollTimer]);

  return {
    onPointerMove,
    onPointerLeave,
    hide,
    view,
  };
}
