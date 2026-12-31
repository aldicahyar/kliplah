import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { replaceClipInLists, type ClipWithStyleOut } from "../../api/clips";
import { PROJECT_KEYS } from "../../api/projects";
import { useOwnedNotice } from "../../lib/useOwnedNotice";
import { useOpenRef } from "../library/useOpenRef";
import type { ClipAudio } from "./clipAudio";
import { copyDoneMessage, undoDoneMessage } from "./copyTargets";
import { CopyMusicDialog } from "./CopyMusicDialog";
import { undoCopy, type CopiedClip } from "./copyMusicRun";

export interface CopyMusicProps {
  open: boolean;
  onClose: () => void;
  clipId: string;
  projectId: string | null;
  /** The audio the user hears in the editor now, saved or not. */
  audio: ClipAudio;
  songName: string;
}

/**
 * "Pakai di klip lain". It stays mounted while the clip is open, because the notice with "Urungkan"
 * outlives the dialog and ends when the user leaves the clip.
 */
export function CopyMusic({ open, onClose, ...dialogProps }: CopyMusicProps) {
  const queryClient = useQueryClient();
  const { pushNotice } = useOwnedNotice();
  const openRef = useOpenRef();

  const onSaved = useCallback(
    (clip: ClipWithStyleOut) => replaceClipInLists(queryClient, clip),
    [queryClient],
  );

  const refreshLists = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["clips", "list"] });
    void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
  }, [queryClient]);

  const undo = async (copied: CopiedClip[]) => {
    const counts = await undoCopy(copied, onSaved);
    refreshLists();
    pushNotice({ message: undoDoneMessage(counts) });
  };

  const finish = (copied: CopiedClip[], failedCount: number) => {
    onClose();
    if (copied.length > 0) refreshLists();
    if (openRef.current) {
      if (copied.length === 0) return;
      pushNotice({
        message: copyDoneMessage(copied.length),
        action: { label: "Urungkan", onClick: () => void undo(copied) },
      });
      return;
    }
    // The editor is gone, and with it the rows that would have told what failed.
    const failed = failedCount > 0 ? ` ${failedCount} klip gagal dipasangi musik.` : "";
    pushNotice({ message: `${copyDoneMessage(copied.length)}${failed}` });
  };

  return open ? <CopyMusicDialog {...dialogProps} onSaved={onSaved} onFinish={finish} /> : null;
}
