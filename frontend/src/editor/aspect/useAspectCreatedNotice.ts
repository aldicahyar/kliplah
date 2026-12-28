import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useOwnedNotice } from "../../lib/useOwnedNotice";
import type { CreatedAspectClip } from "./useAspectActions";

export interface UseAspectCreatedNoticeInput {
  clipId: string;
  created: CreatedAspectClip | null;
  locked: boolean;
  flushNow: () => Promise<boolean>;
}

/** Reports a new version in the capsule; "Buka" saves this clip's pending edits before leaving it. */
export function useAspectCreatedNotice({ clipId, created, locked, flushNow }: UseAspectCreatedNoticeInput): void {
  const navigate = useNavigate();
  const { pushNotice } = useOwnedNotice(clipId);
  // "Buka" is pressed long after the render that pushed it.
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const flushRef = useRef(flushNow);
  flushRef.current = flushNow;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  // Identifies this stay on the clip, so a save that finishes after leaving does nothing.
  const visitRef = useRef<object | null>(null);

  useEffect(() => {
    visitRef.current = {};
    return () => {
      visitRef.current = null;
    };
  }, [clipId]);

  useEffect(() => {
    if (!created) return;
    const href = `/siap-render/${encodeURIComponent(created.id)}/sunting`;
    const show = () => {
      pushNotice({
        message: `Versi ${created.aspect} dibuat`,
        action: { label: "Buka", onClick: () => void open() },
      });
    };
    const open = async () => {
      const visit = visitRef.current;
      const saved = await flushRef.current();
      if (visitRef.current !== visit) return;
      // Locked clips make flushNow() return false by design; there is nothing left to save then.
      if (saved || lockedRef.current) navigateRef.current(href);
      else show();
    };
    show();
  }, [created, pushNotice]);
}
