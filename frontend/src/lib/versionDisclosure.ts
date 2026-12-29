import type { ClipCrossItem } from "../api/clips";
import { isVersion } from "./clipGroups";

type HiddenState = "failed" | "queued" | "rendering";

const HIDDEN_STATE_LABELS: ReadonlyArray<{ state: HiddenState; label: string }> = [
  { state: "failed", label: "gagal" },
  { state: "queued", label: "mengantre" },
  { state: "rendering", label: "sedang dirender" },
];

/** A render under way outranks an older failure: the clip is being tried again. */
function hiddenState(clip: ClipCrossItem): HiddenState | null {
  if (clip.status === "rendering" || clip.active_render_job?.status === "running") return "rendering";
  if (clip.active_render_job?.status === "queued") return "queued";
  if (clip.status === "render_failed" || clip.materials_status === "failed") return "failed";
  return null;
}

/** Text of the toggle button, e.g. "2 versi: 16:9, 1:1". */
export function versionsLabel(versions: ClipCrossItem[]): string {
  return `${versions.length} versi: ${versions.map((version) => version.aspect).join(", ")}`;
}

/** What a closed group would otherwise hide: ticked, failed, queued, and rendering versions. */
export function hiddenVersionNotes(versions: ClipCrossItem[], selectedIds: string[]): string[] {
  const selected = versions.filter((version) => selectedIds.includes(version.id)).length;
  const notes = selected > 0 ? [`${selected} dipilih`] : [];
  for (const { state, label } of HIDDEN_STATE_LABELS) {
    const count = versions.filter((version) => hiddenState(version) === state).length;
    if (count > 0) notes.push(`${count} ${label}`);
  }
  return notes;
}

/**
 * Clip to focus once `clip` leaves the list. Its own version comes first: it takes the primary's place
 * as a full row, even when it was closed until then.
 */
export function nextFocusAfter(
  clip: ClipCrossItem,
  activeItems: ClipCrossItem[],
  shownItems: ClipCrossItem[],
): string | null {
  const ownVersion = activeItems.find(
    (item) => isVersion(item) && item.group.primary_id === clip.id,
  );
  if (ownVersion) return ownVersion.id;
  const index = shownItems.findIndex((item) => item.id === clip.id);
  return shownItems[index + 1]?.id ?? shownItems[index - 1]?.id ?? null;
}
