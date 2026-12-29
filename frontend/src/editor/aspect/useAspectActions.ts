import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { CLIP_KEYS, useDuplicateClip, type ClipWithStyleOut } from "../../api/clips";
import type { EditAction } from "../doc";

export interface UseAspectActionsInput {
  clipId: string;
  locked: boolean;
  flushNow: () => Promise<boolean>;
  dispatch: (action: EditAction) => void;
}

export interface CreatedAspectClip {
  id: string;
  aspect: string;
}

export interface UseAspectActionsResult {
  change: (aspect: string) => void;
  duplicate: (aspect: string) => Promise<boolean>;
  duplicating: boolean;
  error: string | null;
  clearError: () => void;
  created: CreatedAspectClip | null;
}

const UNSAVED_MSG = "Perubahan belum tersimpan. Simpan dulu sebelum menggandakan.";
const FALLBACK_DUPLICATE_ERROR = "Gagal menggandakan klip.";

/** Handles aspect changes and clip duplication (including locked clips) with single-flight guards. */
export function useAspectActions({
  clipId,
  locked,
  flushNow,
  dispatch,
}: UseAspectActionsInput): UseAspectActionsResult {
  const queryClient = useQueryClient();
  const duplicateMutation = useDuplicateClip();
  const [duplicating, setDuplicating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedAspectClip | null>(null);
  const inFlightRef = useRef(false);
  const errorGenRef = useRef(0);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const clipIdRef = useRef(clipId);
  clipIdRef.current = clipId;
  const flushRef = useRef(flushNow);
  flushRef.current = flushNow;

  const change = useCallback(
    (aspect: string) => {
      errorGenRef.current += 1;
      setError(null);
      dispatch({ type: "setAspect", aspect });
    },
    [dispatch],
  );

  const duplicate = useCallback(
    async (aspect: string): Promise<boolean> => {
      if (inFlightRef.current) return false;
      const myGen = (errorGenRef.current += 1);
      inFlightRef.current = true;
      setDuplicating(true);
      setError(null);
      try {
        const ok = await flushRef.current();
        // Locked clips make flushNow() return false by design; server still allows duplicating them.
        if (!lockedRef.current && !ok) {
          if (errorGenRef.current === myGen) setError(UNSAVED_MSG);
          return false;
        }
        const copy = await duplicateMutation.mutateAsync({
          clipId: clipIdRef.current,
          aspect,
        });
        queryClient.setQueryData<ClipWithStyleOut>(CLIP_KEYS.detail(clipIdRef.current), (old) =>
          old ? { ...old, group: copy.group } : old,
        );
        setCreated({ id: copy.id, aspect: copy.aspect ?? aspect });
        return true;
      } catch (err) {
        if (errorGenRef.current === myGen) {
          if (err instanceof ApiError) {
            setError(err.message);
          } else {
            console.error("Gagal menggandakan klip %s ke rasio %s.", clipIdRef.current, aspect, err);
            setError(FALLBACK_DUPLICATE_ERROR);
          }
        }
        return false;
      } finally {
        inFlightRef.current = false;
        setDuplicating(false);
      }
    },
    [duplicateMutation, queryClient],
  );

  const clearError = useCallback(() => {
    errorGenRef.current += 1;
    setError(null);
  }, []);

  return { change, duplicate, duplicating, error, clearError, created };
}
