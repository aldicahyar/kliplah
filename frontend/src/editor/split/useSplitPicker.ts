import { useCallback, useEffect, useRef, useState } from "react";
import { findSegmentIndexAt, type LayoutSegment } from "../../lib/layoutEdit";
import type { SplitPerson } from "../../lib/peopleSplit";
import { applyPeopleSplit, type TimeRange } from "../../lib/splitApply";
import type { EditAction, EditDoc } from "../doc";
import type { Selection } from "../selection";

export interface SplitPickerLink {
  /** New for every opening. */
  key: number;
  segment: LayoutSegment;
  at: number;
  onApply: (people: SplitPerson[], ranges: TimeRange[]) => void;
  onClose: () => void;
}

interface Opening {
  key: number;
  clipId: string;
  start: number;
  end: number;
  at: number;
}

/** The split window of the editor: which part it was opened for, and what its answer does to the clip. */
export function useSplitPicker({
  clipId,
  doc,
  blocked,
  dispatch,
  onSelect,
  pause,
}: {
  clipId: string;
  doc: EditDoc | null;
  blocked: boolean;
  dispatch: (action: EditAction) => void;
  onSelect: (selection: Selection) => void;
  pause: () => void;
}): { open?: (index: number, playerTime: number) => void; picker: SplitPickerLink | null } {
  const [opening, setOpening] = useState<Opening | null>(null);
  const keyRef = useRef(0);
  const docRef = useRef(doc);
  docRef.current = doc;

  const open = useCallback(
    (index: number, playerTime: number) => {
      const segment = docRef.current?.layout_segments[index];
      if (!segment || segment.layout === "stack") return;
      const { start, end } = segment;
      const isInside = playerTime >= start && playerTime < end;
      pause();
      keyRef.current += 1;
      setOpening({ key: keyRef.current, clipId, start, end, at: isInside ? playerTime : (start + end) / 2 });
    },
    [clipId, pause],
  );
  const close = useCallback(() => setOpening(null), []);

  const segment =
    opening && !blocked && opening.clipId === clipId
      ? doc?.layout_segments.find((seg) => seg.start === opening.start && seg.end === opening.end)
      : undefined;
  const isStale = opening !== null && segment === undefined;
  useEffect(() => {
    // For good: the window must not come back once the part looks the same again.
    if (isStale) setOpening(null);
  }, [isStale]);

  const apply = (people: SplitPerson[], ranges: TimeRange[]) => {
    const now = docRef.current;
    if (!opening || !now) return;
    dispatch({ type: "applyPeopleSplit", ranges, people });
    const index = findSegmentIndexAt(applyPeopleSplit(now.layout_segments, ranges, people), opening.at);
    onSelect({ kind: "part", index: Math.max(0, index) });
    close();
  };

  return {
    open: blocked ? undefined : open,
    picker: opening && segment ? { key: opening.key, segment, at: opening.at, onApply: apply, onClose: close } : null,
  };
}
