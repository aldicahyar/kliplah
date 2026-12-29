import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { ApiError } from "../../api/client";
import {
  CLIP_KEYS,
  cancelClipRender,
  deleteVersion,
  type ClipCrossItem,
} from "../../api/clips";
import { PROJECT_KEYS } from "../../api/projects";
import { registerClipWriteGate } from "../../lib/clipWriteGate";
import type { NoticeId } from "../notice/notice";
import { useNotice } from "../notice/NoticeProvider";

export interface VersionDeleteApi {
  hiddenIds: ReadonlySet<string>;
  requestDelete: (clip: ClipCrossItem) => Promise<void>;
  busyId: string | null;
  error: string | null;
  clearError: () => void;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

const NOOP_API: VersionDeleteApi = {
  hiddenIds: EMPTY_SET,
  requestDelete: async () => {},
  busyId: null,
  error: null,
  clearError: () => {},
};

const VersionDeleteContext = createContext<VersionDeleteApi | null>(null);

function deleteMessage(clip: ClipCrossItem, cancelled: boolean): string {
  const base = clip.output_path
    ? `Versi ${clip.aspect} dan berkas hasil rendernya dihapus`
    : `Versi ${clip.aspect} dihapus`;
  return cancelled ? `${base}. Antrean rendernya dibatalkan.` : base;
}

interface PendingDelete {
  clipId: string;
  noticeId: NoticeId;
}

/** App-level deferred delete for clip versions, timed solely by the NoticeCapsule. */
export function VersionDeleteProvider({ children }: { children: ReactNode }): ReactElement {
  const queryClient = useQueryClient();
  const { pushNotice, dismissNotice } = useNotice();
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hiddenRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<PendingDelete | null>(null);
  const inFlightDeleteRef = useRef<Promise<void> | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());

  const addHidden = useCallback((clipId: string) => {
    if (hiddenRef.current.has(clipId)) return;
    const next = new Set(hiddenRef.current);
    next.add(clipId);
    hiddenRef.current = next;
    setHiddenIds(next);
  }, []);

  const removeHidden = useCallback((clipId: string) => {
    if (!hiddenRef.current.has(clipId)) return;
    const next = new Set(hiddenRef.current);
    next.delete(clipId);
    hiddenRef.current = next;
    setHiddenIds(next);
  }, []);

  const invalidateAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: CLIP_KEYS.all });
    void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
  }, [queryClient]);

  const commitDelete = useCallback(
    (clipId: string) => {
      if (pendingRef.current?.clipId === clipId) {
        pendingRef.current = null;
      }
      // Dispatch DELETE synchronously so `pagehide` fires fetch(..., { keepalive: true }) before unload.
      const request = deleteVersion(clipId).then(
        () => {
          invalidateAll();
        },
        (err: unknown) => {
          const isGone = err instanceof ApiError && (err.code === "NOT_FOUND" || err.status === 404);
          if (!isGone) {
            removeHidden(clipId);
            setError(err instanceof ApiError ? err.message : "Gagal menghapus versi klip.");
          }
          invalidateAll();
        },
      );
      const tracked = request.finally(() => {
        if (inFlightDeleteRef.current === tracked) {
          inFlightDeleteRef.current = null;
        }
      });
      inFlightDeleteRef.current = tracked;
    },
    [invalidateAll, removeHidden],
  );

  const settle = useCallback((): Promise<void> | null => {
    const pending = pendingRef.current;
    if (pending) {
      dismissNotice(pending.noticeId);
    }
    return inFlightDeleteRef.current;
  }, [dismissNotice]);

  useEffect(() => registerClipWriteGate(settle), [settle]);

  useEffect(() => {
    const onPageHide = () => {
      settle();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [settle]);

  const runRequestDelete = useCallback(
    async (clip: ClipCrossItem): Promise<void> => {
      const settling = settle();
      if (settling) await settling;
      setError(null);
      setBusyId(clip.id);
      let cancelled = false;
      try {
        const res = await cancelClipRender(clip.id);
        cancelled = res.cancelled;
      } catch (err) {
        setError(
          err instanceof ApiError ? err.message : "Gagal membatalkan antrean render versi.",
        );
        invalidateAll();
        setBusyId(null);
        return;
      }
      setBusyId(null);
      addHidden(clip.id);
      if (cancelled) {
        void queryClient.invalidateQueries({ queryKey: CLIP_KEYS.all });
      }
      const noticeId = pushNotice({
        message: deleteMessage(clip, cancelled),
        action: {
          label: "Urungkan",
          onClick: () => {
            if (pendingRef.current?.clipId === clip.id) {
              pendingRef.current = null;
            }
            removeHidden(clip.id);
          },
        },
        onEnd: (reason) => {
          if (reason !== "action") {
            commitDelete(clip.id);
          } else if (pendingRef.current?.clipId === clip.id) {
            pendingRef.current = null;
          }
        },
      });
      pendingRef.current = { clipId: clip.id, noticeId };
    },
    [addHidden, commitDelete, invalidateAll, pushNotice, queryClient, removeHidden, settle],
  );

  const requestDelete = useCallback(
    (clip: ClipCrossItem): Promise<void> => {
      const next = chainRef.current.then(() => runRequestDelete(clip));
      chainRef.current = next.catch(() => undefined);
      return next;
    },
    [runRequestDelete],
  );

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo<VersionDeleteApi>(
    () => ({ hiddenIds, requestDelete, busyId, error, clearError }),
    [busyId, clearError, error, hiddenIds, requestDelete],
  );

  return (
    <VersionDeleteContext.Provider value={value}>
      {children}
    </VersionDeleteContext.Provider>
  );
}

export function useVersionDelete(): VersionDeleteApi {
  return useContext(VersionDeleteContext) ?? NOOP_API;
}
