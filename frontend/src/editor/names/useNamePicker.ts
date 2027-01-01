import { useCallback, useEffect, useRef, useState } from "react";
import type { LayoutSegment } from "../../lib/layoutEdit";
import type { PersonName } from "../../lib/nameLabel";
import type { TimeRange } from "../../lib/splitApply";
import type { EditAction, EditDoc } from "../doc";

export interface NamePickerLink {
  key: number;
  segment: LayoutSegment;
  at: number;
  onApply: (names: PersonName[], ranges: TimeRange[]) => void;
  onClose: () => void;
}

interface Opening {
  key: number;
  clipId: string;
  start: number;
  end: number;
  at: number;
}

/** Manages the open "Nama orang" dialog and closes it automatically if its part changes underneath. */
export function useNamePicker({
  clipId,
  doc,
  blocked,
  dispatch,
  pause,
}: {
  clipId: string;
  doc: EditDoc | null;
  blocked: boolean;
  dispatch: (action: EditAction) => void;
  pause: () => void;
}): { open?: (index: number, playerTime: number) => void; picker: NamePickerLink | null } {
  const [opening, setOpening] = useState<Opening | null>(null);
  const keyRef = useRef(0);
  const docRef = useRef(doc);
  docRef.current = doc;

  const open = useCallback(
    (index: number, playerTime: number) => {
      const segment = docRef.current?.layout_segments[index];
      if (!segment) return;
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
    if (isStale) setOpening(null);
  }, [isStale]);

  const apply = (names: PersonName[], ranges: TimeRange[]) => {
    if (!opening || !docRef.current) return;
    dispatch({ type: "applyNames", ranges, names });
    close();
  };

  return {
    open: blocked ? undefined : open,
    picker: opening && segment ? { key: opening.key, segment, at: opening.at, onApply: apply, onClose: close } : null,
  };
}
