import type { ClipCrossItem } from "../../api/clips";
import { HoldButton } from "../HoldButton";
import { useNotice } from "../notice/NoticeProvider";
import { useVersionDelete } from "./VersionDeleteProvider";

export interface VersionDeleteButtonProps {
  clip: ClipCrossItem;
  disabled?: boolean;
}

/** Press-and-hold delete control for clip versions (0.8 s hold, then 6 s capsule undo). */
export function VersionDeleteButton({ clip, disabled = false }: VersionDeleteButtonProps) {
  const { pushNotice } = useNotice();
  const { requestDelete, busyId } = useVersionDelete();

  return (
    <HoldButton
      label="Hapus"
      ariaLabel={`Hapus versi ${clip.aspect}, tahan sampai terisi penuh`}
      disabled={disabled || busyId === clip.id}
      onHold={() => void requestDelete(clip)}
      onShort={() => pushNotice({ message: "Tahan sampai terisi penuh", icon: "info" })}
    />
  );
}
