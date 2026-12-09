import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ClipCrossItem,
  replaceClipInLists,
  updateClipPieces,
} from "../api/clips";
import { normalizeClipPieces, type NormalizedPiece, type TranscriptSentence } from "./clipPreview";
import {
  nudgeBound,
  toPatchPieces,
  type TrimEdge,
  type TrimStep,
} from "./clipTrim";

const DEBOUNCE_MS = 600;

function piecesEqual(a: NormalizedPiece[], b: NormalizedPiece[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].projectId !== b[i].projectId ||
      Math.abs(a[i].start - b[i].start) > 1e-6 ||
      Math.abs(a[i].end - b[i].end) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

export function useClipTrim() {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, NormalizedPiece[]>>({});
  const [errors, setErrors] = useState<Record<string, string | null>>({});

  const draftsRef = useRef<Record<string, NormalizedPiece[]>>({});
  const baselinesRef = useRef<Record<string, NormalizedPiece[]>>({});
  const lastClipRef = useRef<Record<string, ClipCrossItem>>({});
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const seqRef = useRef<Record<string, number>>({});
  const inFlightRef = useRef<Record<string, Promise<void>>>({});

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of Object.keys(timers)) {
        clearTimeout(timers[id]);
      }
    };
  }, []);

  const setDraft = useCallback((clipId: string, next: NormalizedPiece[] | undefined) => {
    if (next === undefined) {
      const rest = { ...draftsRef.current };
      delete rest[clipId];
      draftsRef.current = rest;
      setDrafts(rest);
    } else {
      const updated = { ...draftsRef.current, [clipId]: next };
      draftsRef.current = updated;
      setDrafts(updated);
    }
  }, []);

  const setClipError = useCallback((clipId: string, msg: string | null) => {
    setErrors((prev) => ({ ...prev, [clipId]: msg }));
  }, []);

  const sendLatest = useCallback(
    async (clipId: string): Promise<void> => {
      const existing = inFlightRef.current[clipId];
      if (existing) {
        await existing;
      }

      const run = async (): Promise<void> => {
        while (draftsRef.current[clipId]) {
          const piecesToSend = draftsRef.current[clipId];
          const clip = lastClipRef.current[clipId];
          if (!piecesToSend || !clip) return;
          const sentSeq = seqRef.current[clipId] ?? 0;

          try {
            const updated = await updateClipPieces(
              clipId,
              toPatchPieces(clip.pieces, piecesToSend),
            );
            if ((seqRef.current[clipId] ?? 0) === sentSeq) {
              replaceClipInLists(queryClient, updated);
              setDraft(clipId, undefined);
              setClipError(clipId, null);
              return;
            }
            // A newer nudge happened while this PATCH was in flight; loop and send latest.
          } catch (err) {
            if ((seqRef.current[clipId] ?? 0) === sentSeq) {
              setDraft(clipId, undefined);
              setClipError(
                clipId,
                err instanceof Error ? err.message : "Gagal menyimpan batas klip.",
              );
            }
            throw err;
          }
        }
      };

      const promise = run().finally(() => {
        if (inFlightRef.current[clipId] === promise) {
          delete inFlightRef.current[clipId];
        }
      });
      inFlightRef.current[clipId] = promise;
      return promise;
    },
    [queryClient, setClipError, setDraft],
  );

  const scheduleSend = useCallback(
    (clipId: string) => {
      if (timersRef.current[clipId]) {
        clearTimeout(timersRef.current[clipId]);
      }
      timersRef.current[clipId] = setTimeout(() => {
        delete timersRef.current[clipId];
        void sendLatest(clipId).catch(() => {});
      }, DEBOUNCE_MS);
    },
    [sendLatest],
  );

  const piecesFor = useCallback(
    (clip: ClipCrossItem): NormalizedPiece[] => {
      return drafts[clip.id] ?? normalizeClipPieces(clip.pieces, clip.project_id ?? "");
    },
    [drafts],
  );

  const nudge = useCallback(
    (
      clip: ClipCrossItem,
      edge: TrimEdge,
      step: TrimStep,
      sentences: TranscriptSentence[],
      durationSec: number | null,
    ): NormalizedPiece[] | null => {
      const current =
        draftsRef.current[clip.id] ?? normalizeClipPieces(clip.pieces, clip.project_id ?? "");
      if (!baselinesRef.current[clip.id]) {
        baselinesRef.current[clip.id] = normalizeClipPieces(clip.pieces, clip.project_id ?? "");
      }
      const next = nudgeBound(current, edge, step, sentences, { durationSec });
      if (!next) return null;

      lastClipRef.current[clip.id] = clip;
      seqRef.current[clip.id] = (seqRef.current[clip.id] ?? 0) + 1;
      setClipError(clip.id, null);
      setDraft(clip.id, next);
      scheduleSend(clip.id);
      return next;
    },
    [scheduleSend, setClipError, setDraft],
  );

  const reset = useCallback(
    (clip: ClipCrossItem): NormalizedPiece[] | null => {
      const baseline = baselinesRef.current[clip.id];
      if (!baseline) return null;
      lastClipRef.current[clip.id] = clip;
      seqRef.current[clip.id] = (seqRef.current[clip.id] ?? 0) + 1;
      setClipError(clip.id, null);
      setDraft(clip.id, baseline);
      scheduleSend(clip.id);
      return baseline;
    },
    [scheduleSend, setClipError, setDraft],
  );

  const isDirty = useCallback(
    (clip: ClipCrossItem): boolean => {
      const baseline = baselinesRef.current[clip.id];
      if (!baseline) return false;
      const current = drafts[clip.id] ?? normalizeClipPieces(clip.pieces, clip.project_id ?? "");
      return !piecesEqual(current, baseline);
    },
    [drafts],
  );

  const flush = useCallback(
    async (clipId: string): Promise<void> => {
      if (timersRef.current[clipId]) {
        clearTimeout(timersRef.current[clipId]);
        delete timersRef.current[clipId];
      }
      const inFlight = inFlightRef.current[clipId];
      if (inFlight) {
        await inFlight;
      }
      if (draftsRef.current[clipId]) {
        await sendLatest(clipId);
      }
    },
    [sendLatest],
  );

  const error = useCallback(
    (clipId: string): string | null => errors[clipId] ?? null,
    [errors],
  );

  return {
    piecesFor,
    nudge,
    reset,
    isDirty,
    flush,
    error,
  };
}
