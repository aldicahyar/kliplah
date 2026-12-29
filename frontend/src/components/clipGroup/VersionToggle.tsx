import type { ClipCrossItem } from "../../api/clips";
import { hiddenVersionNotes, versionsLabel } from "../../lib/versionDisclosure";

export interface VersionToggleProps {
  versions: ClipCrossItem[];
  selectedIds: string[];
  open: boolean;
  controlsId: string;
  onToggle: () => void;
}

/**
 * Opens or closes the versions under a primary clip. The click also reaches the clip row on purpose:
 * that moves the review focus to the primary clip, so a closing version never keeps it.
 */
export function VersionToggle({
  versions,
  selectedIds,
  open,
  controlsId,
  onToggle,
}: VersionToggleProps) {
  const notes = open ? [] : hiddenVersionNotes(versions, selectedIds);
  return (
    <button
      type="button"
      className="version-toggle"
      aria-expanded={open}
      aria-controls={controlsId}
      onClick={onToggle}
    >
      <span className="version-toggle-arrow" aria-hidden="true">
        {open ? "▾" : "▸"}
      </span>
      <span>{[versionsLabel(versions), ...notes].join(" · ")}</span>
    </button>
  );
}
