import type { ClipCrossItem } from "../api/clips";
import type { components } from "../api/schema";

export type ClipGroupMember = components["schemas"]["ClipGroupMemberOut"];
type Grouped = Pick<ClipCrossItem, "id" | "aspect" | "group">;

export interface ClipRowModel {
  clip: ClipCrossItem;
  /** Set when rendered indented beneath its primary clip; null for a full-width row. */
  primary: ClipCrossItem | null;
  firstOfGroup: boolean;
}

interface ListDestination {
  label: string;
  path: string;
  statuses: ReadonlySet<string>;
}

const LIST_DESTINATIONS: readonly ListDestination[] = [
  { label: "Antrean tinjau", path: "/tinjau", statuses: new Set(["proposed"]) },
  { label: "Siap render", path: "/siap-render", statuses: new Set(["ready", "approved"]) },
  {
    label: "Selesai render",
    path: "/selesai",
    statuses: new Set(["rendering", "rendered", "render_failed"]),
  },
];

export function isVersion(clip: Grouped): boolean {
  return clip.group.primary_id !== clip.id;
}

export function canReject(clip: Grouped): boolean {
  return !isVersion(clip) && clip.group.members.length === 1;
}

export function rejectBlockedReason(clip: Grouped): string | null {
  if (isVersion(clip)) {
    return "Versi tidak bisa ditolak. Tahan Hapus untuk menghapusnya.";
  }
  const versionAspects = clip.group.members
    .filter((m) => m.id !== clip.id)
    .map((m) => m.aspect);
  if (versionAspects.length > 0) {
    return `Klip ini masih punya versi ${versionAspects.join(", ")}. Hapus versinya dulu.`;
  }
  return null;
}

/** Splits a reject request into the clips that may be rejected and a message about the skipped ones. */
export function splitRejectable(clips: ClipCrossItem[]): {
  targets: ClipCrossItem[];
  note: string | undefined;
  blockedMessage: string | null;
} {
  const targets = clips.filter(canReject);
  const skipped = clips.length - targets.length;
  if (skipped === 0) return { targets, note: undefined, blockedMessage: null };
  const reason = "dilewati karena versi atau masih punya versi.";
  const note = `${skipped} ${reason}`;
  if (targets.length > 0) return { targets, note, blockedMessage: null };
  const singleReason = clips.length === 1 ? rejectBlockedReason(clips[0]) : null;
  return { targets, note, blockedMessage: singleReason ?? `${skipped} klip ${reason}` };
}

export function buildClipRows(items: ClipCrossItem[]): ClipRowModel[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const seenGroups = new Set<string>();
  return items.map((clip) => {
    const primaryId = clip.group.primary_id;
    const firstOfGroup = !seenGroups.has(primaryId);
    seenGroups.add(primaryId);
    const primary = isVersion(clip) ? (byId.get(primaryId) ?? null) : null;
    return { clip, primary, firstOfGroup };
  });
}

export function elsewhere(
  clip: Grouped,
  items: ClipCrossItem[],
): Array<{ label: string; to: string }> {
  if (isVersion(clip)) return [];
  const visibleIds = new Set(items.map((item) => item.id));
  const links: Array<{ label: string; to: string }> = [];
  for (const dest of LIST_DESTINATIONS) {
    const matches = clip.group.members.filter(
      (member) =>
        member.id !== clip.id &&
        !visibleIds.has(member.id) &&
        dest.statuses.has(member.status),
    );
    if (matches.length > 0) {
      links.push({
        label: `${matches.length} versi di ${dest.label}`,
        to: `${dest.path}?highlight=${encodeURIComponent(matches[0].id)}`,
      });
    }
  }
  return links;
}

export function twinReason(members: ClipGroupMember[]): string | null {
  const counts = new Map<string, number>();
  for (const member of members) {
    counts.set(member.aspect, (counts.get(member.aspect) ?? 0) + 1);
  }
  for (const [aspect, count] of counts) {
    if (count >= 2) {
      const label = count === 2 ? "dua" : String(count);
      return `Ada ${label} versi ${aspect}. Hapus salah satu dulu.`;
    }
  }
  return null;
}

export function unqueuedInGroup(items: ClipCrossItem[], primaryId: string): string[] {
  return items
    .filter((item) => item.group.primary_id === primaryId && !item.active_render_job)
    .map((item) => item.id);
}
