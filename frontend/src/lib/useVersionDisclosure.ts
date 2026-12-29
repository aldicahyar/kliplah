import { useCallback, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import type { ClipCrossItem } from "../api/clips";
import { isVersion } from "./clipGroups";

export interface VersionDisclosure {
  isOpen: (primaryId: string) => boolean;
  toggle: (primaryId: string) => void;
  /** The list without versions that are closed under their primary clip. */
  shownItems: ClipCrossItem[];
  /** The clip itself, or its primary clip while the clip is a closed version. */
  focusTarget: (clipId: string) => string;
}

/** Open/closed state of the versions under each primary clip; closed until opened or highlighted. */
export function useVersionDisclosure(
  items: ClipCrossItem[],
  highlightId: string | null,
): VersionDisclosure {
  const { key: visitKey } = useLocation();
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  // Closing a highlighted group lasts for this visit only, so following the link again reopens it.
  const [dismissedVisit, setDismissedVisit] = useState<string | null>(null);

  const openPrimaryIds = useMemo(() => {
    const highlighted = items.find((item) => item.id === highlightId);
    if (!highlighted || !isVersion(highlighted) || dismissedVisit === visitKey) return openIds;
    return new Set(openIds).add(highlighted.group.primary_id);
  }, [dismissedVisit, highlightId, items, openIds, visitKey]);

  const closedPrimaryIds = useMemo(
    () =>
      new Set(
        items
          .filter((item) => !isVersion(item) && !openPrimaryIds.has(item.id))
          .map((item) => item.id),
      ),
    [items, openPrimaryIds],
  );

  // A primary clip that is leaving the list no longer hides its versions: they are about to stand alone.
  const isOpen = useCallback(
    (primaryId: string) => !closedPrimaryIds.has(primaryId),
    [closedPrimaryIds],
  );

  const toggle = useCallback(
    (primaryId: string) => {
      const willOpen = !openPrimaryIds.has(primaryId);
      const highlightedPrimaryId = items.find((item) => item.id === highlightId)?.group.primary_id;
      if (!willOpen && highlightedPrimaryId === primaryId) setDismissedVisit(visitKey);
      setOpenIds((prev) => {
        const next = new Set(prev);
        if (willOpen) next.add(primaryId);
        else next.delete(primaryId);
        return next;
      });
    },
    [highlightId, items, openPrimaryIds, visitKey],
  );

  const shownItems = useMemo(
    () => items.filter((item) => !isVersion(item) || !closedPrimaryIds.has(item.group.primary_id)),
    [closedPrimaryIds, items],
  );

  const focusTarget = useCallback(
    (clipId: string) => {
      const primaryId = items.find((item) => item.id === clipId)?.group.primary_id;
      return primaryId && closedPrimaryIds.has(primaryId) ? primaryId : clipId;
    },
    [closedPrimaryIds, items],
  );

  return { isOpen, toggle, shownItems, focusTarget };
}
