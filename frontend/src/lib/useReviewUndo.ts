import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipCrossItem } from "../api/clips";

export const EXIT_MS = 180;
export const UNDO_MS = 6000;

export type ReviewDecision = "ready" | "reject";

export interface LastDecision {
  kind: ReviewDecision;
  ids: string[];
  message: string;
  startedAt: number;
  bulk?: boolean;
}

export interface DecideResult {
  ok: string[];
  failed: string[];
}

export interface UseReviewUndoOptions {
  items: ClipCrossItem[];
  /** Kirim keputusan ke server; kembalikan id yang berhasil. Satu id memakai endpoint tunggal, lebih dari satu bulk. */
  send: (kind: ReviewDecision, ids: string[]) => Promise<string[]>;
  /** Pulihkan id ke `proposed`. */
  restore: (ids: string[], isBulk?: boolean) => Promise<void>;
  reducedMotion: boolean;
}

interface SnapshotEntry {
  clip: ClipCrossItem;
  index: number;
}

function truncateHook(raw: string | null | undefined): string {
  const clean = raw?.trim() || "Klip tanpa judul";
  return clean.length > 60 ? `${clean.slice(0, 60)}...` : clean;
}

export function describeDecision(
  kind: ReviewDecision,
  clips: ClipCrossItem[],
  bulk = clips.length > 1,
): string {
  if (!bulk && clips.length === 1) {
    const hook = truncateHook(clips[0]?.hook_text);
    return kind === "ready" ? `Disetujui ke siap render: ${hook}` : `Ditolak: ${hook}`;
  }
  return kind === "ready"
    ? `${clips.length} klip disetujui ke siap render.`
    : `${clips.length} klip ditolak.`;
}

export function useReviewUndo({
  items,
  send,
  restore,
  reducedMotion,
}: UseReviewUndoOptions) {
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set());
  const [snapshots, setSnapshots] = useState<Map<string, SnapshotEntry>>(() => new Map());
  const [last, setLast] = useState<LastDecision | null>(null);
  const [undoPending, setUndoPending] = useState(false);

  const hiddenRef = useRef<Set<string>>(hiddenIds);
  const leavingRef = useRef<Set<string>>(leavingIds);
  const lastRef = useRef<LastDecision | null>(last);
  const undoPendingRef = useRef(undoPending);
  const exitTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  hiddenRef.current = hiddenIds;
  leavingRef.current = leavingIds;
  lastRef.current = last;
  undoPendingRef.current = undoPending;

  useEffect(() => {
    return () => {
      for (const timer of exitTimersRef.current.values()) {
        clearTimeout(timer);
      }
      exitTimersRef.current.clear();
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
    };
  }, []);

  // Drop hidden ids once they are no longer in server `items` and no longer leaving.
  useEffect(() => {
    const itemIds = new Set(items.map((c) => c.id));
    setHiddenIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (itemIds.has(id) || leavingRef.current.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      if (changed) {
        hiddenRef.current = next;
        return next;
      }
      return prev;
    });
  }, [items]);

  const clearExitForIds = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    for (const id of ids) {
      const t = exitTimersRef.current.get(id);
      if (t) {
        clearTimeout(t);
        exitTimersRef.current.delete(id);
      }
    }
    setLeavingIds((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const id of ids) {
        if (next.delete(id)) changed = true;
      }
      if (changed) {
        leavingRef.current = next;
        return next;
      }
      return prev;
    });
    setSnapshots((prev) => {
      const next = new Map(prev);
      let changed = false;
      for (const id of ids) {
        if (next.delete(id)) changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  const unhideIds = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setHiddenIds((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const id of ids) {
        if (next.delete(id)) changed = true;
      }
      if (changed) {
        hiddenRef.current = next;
        return next;
      }
      return prev;
    });
  }, []);

  const decide = useCallback(
    async (kind: ReviewDecision, clips: ClipCrossItem[]): Promise<DecideResult> => {
      const candidates = clips.filter(
        (c) => !hiddenRef.current.has(c.id) && !leavingRef.current.has(c.id),
      );
      if (candidates.length === 0) {
        return { ok: [], failed: [] };
      }

      const candidateIds = candidates.map((c) => c.id);
      const indexById = new Map(items.map((c, idx) => [c.id, idx]));

      // Mark hidden immediately so double-presses are ignored.
      const nextHidden = new Set(hiddenRef.current);
      for (const id of candidateIds) nextHidden.add(id);
      hiddenRef.current = nextHidden;
      setHiddenIds(nextHidden);

      if (!reducedMotion) {
        const nextLeaving = new Set(leavingRef.current);
        for (const id of candidateIds) nextLeaving.add(id);
        leavingRef.current = nextLeaving;
        setLeavingIds(nextLeaving);

        setSnapshots((prev) => {
          const next = new Map(prev);
          for (const clip of candidates) {
            next.set(clip.id, {
              clip,
              index: indexById.get(clip.id) ?? items.length,
            });
          }
          return next;
        });

        for (const id of candidateIds) {
          const prevTimer = exitTimersRef.current.get(id);
          if (prevTimer) clearTimeout(prevTimer);
          const timer = setTimeout(() => {
            exitTimersRef.current.delete(id);
            clearExitForIds([id]);
          }, EXIT_MS);
          exitTimersRef.current.set(id, timer);
        }
      }

      let okIds: string[] = [];
      try {
        okIds = await send(kind, candidateIds);
      } catch {
        okIds = [];
      }

      const okSet = new Set(okIds);
      const failedIds = candidateIds.filter((id) => !okSet.has(id));
      if (failedIds.length > 0) {
        clearExitForIds(failedIds);
        unhideIds(failedIds);
      }

      if (okIds.length > 0) {
        const okClips = candidates.filter((c) => okSet.has(c.id));
        const nextLast: LastDecision = {
          kind,
          ids: okIds,
          message: describeDecision(kind, okClips, candidates.length > 1),
          startedAt: Date.now(),
          bulk: candidates.length > 1,
        };
        lastRef.current = nextLast;
        setLast(nextLast);
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => {
          undoTimerRef.current = null;
          lastRef.current = null;
          setLast(null);
        }, UNDO_MS);
      }

      return { ok: okIds, failed: failedIds };
    },
    [items, reducedMotion, send, clearExitForIds, unhideIds],
  );

  const undo = useCallback(async (): Promise<string[] | null> => {
    const currentLast = lastRef.current;
    if (!currentLast || undoPendingRef.current) {
      return null;
    }
    undoPendingRef.current = true;
    setUndoPending(true);
    try {
      await (currentLast.bulk ? restore(currentLast.ids, true) : restore(currentLast.ids));
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      clearExitForIds(currentLast.ids);
      unhideIds(currentLast.ids);
      lastRef.current = null;
      setLast(null);
      return currentLast.ids;
    } finally {
      undoPendingRef.current = false;
      setUndoPending(false);
    }
  }, [restore, clearExitForIds, unhideIds]);

  const visibleItems = useMemo(() => {
    const base = items.filter((c) => !hiddenIds.has(c.id));
    if (snapshots.size === 0) return base;
    const baseIds = new Set(base.map((c) => c.id));
    const toInsert = Array.from(snapshots.values())
      .filter((entry) => !baseIds.has(entry.clip.id))
      .sort((a, b) => a.index - b.index);
    const out = [...base];
    for (const entry of toInsert) {
      out.splice(Math.min(entry.index, out.length), 0, entry.clip);
    }
    return out;
  }, [items, hiddenIds, snapshots]);

  return {
    visibleItems,
    leavingIds,
    decide,
    last,
    undo,
    undoPending,
  };
}
