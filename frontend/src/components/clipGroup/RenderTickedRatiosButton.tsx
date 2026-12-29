import { useId } from "react";
import type { ClipCrossItem } from "../../api/clips";
import { twinReason } from "../../lib/clipGroups";

export interface RenderTickedRatiosButtonProps {
  clip: ClipCrossItem;
  items: ClipCrossItem[];
  selectedIds: string[];
  pending: boolean;
  onRender: (ids: string[]) => void;
}

/** Queues the ticked clips of one group in a single bulk call; absent until one of them is ticked. */
export function RenderTickedRatiosButton({
  clip,
  items,
  selectedIds,
  pending,
  onRender,
}: RenderTickedRatiosButtonProps) {
  const reasonId = useId();
  const listedInGroup = items.filter((item) => item.group.primary_id === clip.group.primary_id);
  const ticked = listedInGroup.filter(
    (item) => selectedIds.includes(item.id) && !item.active_render_job,
  );
  if (listedInGroup.length < 2 || ticked.length === 0) return null;
  const blockedReason = twinReason(ticked);

  return (
    <span className="render-ratios-wrap">
      <button
        type="button"
        className="link-act"
        disabled={pending || blockedReason !== null}
        aria-describedby={blockedReason ? reasonId : undefined}
        onClick={(e) => {
          e.stopPropagation();
          onRender(ticked.map((item) => item.id));
        }}
      >
        {`Render rasio terpilih (${ticked.length})`}
      </button>
      {blockedReason ? (
        <span id={reasonId} className="render-ratios-reason">
          {blockedReason}
        </span>
      ) : null}
    </span>
  );
}
