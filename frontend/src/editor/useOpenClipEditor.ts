import { useCallback, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";

export interface UseOpenClipEditorInput {
  clipId?: string;
  locked: boolean;
  flushNow: () => Promise<boolean>;
}

/** Saves pending edits on the current clip before navigating to another clip's editor. */
export function useOpenClipEditor({
  clipId,
  locked,
  flushNow,
}: UseOpenClipEditorInput): (targetClipId: string) => Promise<boolean> {
  const navigate = useNavigate();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const flushRef = useRef(flushNow);
  flushRef.current = flushNow;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  // Identifies this stay on the clip so a save that finishes after leaving does nothing.
  const visitRef = useRef<object | null>(null);

  useEffect(() => {
    visitRef.current = {};
    return () => {
      visitRef.current = null;
    };
  }, [clipId]);

  return useCallback(async (targetClipId: string): Promise<boolean> => {
    const visit = visitRef.current;
    const saved = await flushRef.current();
    if (visitRef.current !== visit) return false;
    // Locked clips make flushNow() return false by design; there is nothing left to save then.
    if (saved || lockedRef.current) {
      navigateRef.current(`/siap-render/${encodeURIComponent(targetClipId)}/sunting`);
      return true;
    }
    return false;
  }, []);
}
