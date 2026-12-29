import { useId } from "react";
import type { ClipCrossItem } from "../../api/clips";
import { twinReason, unqueuedInGroup } from "../../lib/clipGroups";

export interface RenderAllRatiosButtonProps {
  clip: ClipCrossItem;
  items: ClipCrossItem[];
  pending: boolean;
  onRender: (ids: string[]) => void;
}

/** Group-level button that queues every unqueued clip of a group in one bulk call. */
export function RenderAllRatiosButton({
  clip,
  items,
  pending,
  onRender,
}: RenderAllRatiosButtonProps) {
  const reasonId = useId();
  const ids = unqueuedInGroup(items, clip.group.primary_id);
  if (ids.length < 2) return null;
  const blockedReason = twinReason(clip.group.members);

  return (
    <div className="render-all-ratios-wrap">
      <button
        type="button"
        className="btn-outline"
        disabled={pending || blockedReason !== null}
        aria-describedby={blockedReason ? reasonId : undefined}
        onClick={(e) => {
          e.stopPropagation();
          onRender(ids);
        }}
      >
        {`Render semua rasio (${ids.length})`}
      </button>
      {blockedReason ? (
        <span id={reasonId} className="render-all-ratios-reason">
          {blockedReason}
        </span>
      ) : null}
    </div>
  );
}
