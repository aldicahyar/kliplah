import { useEffect, useRef } from "react";
import { useOwnedNotice } from "../../lib/useOwnedNotice";
import { useOpenClipEditor } from "../useOpenClipEditor";
import type { CreatedAspectClip } from "./useAspectActions";

export interface UseAspectCreatedNoticeInput {
  clipId: string;
  created: CreatedAspectClip | null;
  locked: boolean;
  flushNow: () => Promise<boolean>;
}

/** Reports a new version in the capsule; "Buka" saves this clip's pending edits before leaving it. */
export function useAspectCreatedNotice({
  clipId,
  created,
  locked,
  flushNow,
}: UseAspectCreatedNoticeInput): void {
  const { pushNotice } = useOwnedNotice(clipId);
  const openClip = useOpenClipEditor({ clipId, locked, flushNow });
  const openClipRef = useRef(openClip);
  openClipRef.current = openClip;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, [clipId]);

  useEffect(() => {
    if (!created) return;
    const show = () => {
      pushNotice({
        message: `Versi ${created.aspect} dibuat`,
        action: {
          label: "Buka",
          onClick: () => {
            void openClipRef.current(created.id).then((opened) => {
              if (!opened && mountedRef.current) show();
            });
          },
        },
      });
    };
    show();
  }, [created, pushNotice]);
}
