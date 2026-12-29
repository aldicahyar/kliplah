import type { ClipCrossListResponse } from "../api/clips";
import type { components } from "../api/schema";

export type ClipGroup = components["schemas"]["ClipGroupOut"];

export function hideFromGroup<T extends { group: ClipGroup }>(
  clip: T,
  hidden: ReadonlySet<string>,
): T {
  if (hidden.size === 0) return clip;
  const members = clip.group.members;
  const nextMembers = members.filter((member) => !hidden.has(member.id));
  if (nextMembers.length === members.length) return clip;
  return {
    ...clip,
    group: {
      ...clip.group,
      members: nextMembers,
    },
  };
}

export function hideFromList(
  data: ClipCrossListResponse,
  hidden: ReadonlySet<string>,
): ClipCrossListResponse {
  if (hidden.size === 0) return data;
  let removedCount = 0;
  let anyChanged = false;
  const nextItems: ClipCrossListResponse["items"] = [];

  for (const item of data.items) {
    if (hidden.has(item.id)) {
      removedCount += 1;
      anyChanged = true;
      continue;
    }
    const updated = hideFromGroup(item, hidden);
    if (updated !== item) anyChanged = true;
    nextItems.push(updated);
  }

  if (!anyChanged) return data;
  return {
    ...data,
    items: nextItems,
    total: Math.max(0, data.total - removedCount),
  };
}

interface ListNotice {
  title: string;
  message: string;
}

/** Notice for a page without rows; `total` counts the clips that are still visible across all pages. */
export function emptyListNotice(total: number, whenListEmpty: ListNotice): ListNotice {
  if (total <= 0) return whenListEmpty;
  return { title: "HALAMAN INI KOSONG", message: "Klip lain ada di halaman lain." };
}
