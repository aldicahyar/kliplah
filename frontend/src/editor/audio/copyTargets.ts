import type { ClipCrossItem } from "../../api/clips";
import type { ClipAudio } from "./clipAudio";

/** One row of "Pakai musik ini di klip lain". */
export interface CopyTarget {
  id: string;
  title: string;
  aspect: string;
  hasMusic: boolean;
  /** Already rendered, so its video keeps the old sound until it is rendered again. */
  rendered: boolean;
  /** Why the clip cannot be chosen; null when it can. */
  blocked: string | null;
}

export interface CopyGroup {
  key: string;
  title: string;
  /** The group of the video the open clip comes from. */
  current: boolean;
  targets: CopyTarget[];
}

export interface CopySource {
  clipId: string;
  /** Null for a compilation. */
  projectId: string | null;
}

export interface UndoCounts {
  restored: number;
  changed: number;
  locked: number;
  failed: number;
}

const COMPILATION_KEY = "kompilasi";
const LABEL_SEPARATOR = " · ";

/** Why the server is not to touch this clip now: the same lock as in the editor (`useEditorDoc`). */
export function renderLock(clip: Pick<ClipCrossItem, "status" | "active_render_job">): string | null {
  const job = clip.active_render_job?.status;
  if (clip.status === "rendering" || job === "running") return "sedang dirender";
  return job === "queued" ? "menunggu render" : null;
}

function usesUnavailableVideo(clip: ClipCrossItem, unavailable: ReadonlySet<string>): boolean {
  const ids = [clip.project_id, ...clip.pieces.map((piece) => piece.project_id)];
  return ids.some((id) => typeof id === "string" && unavailable.has(id));
}

function toTarget(clip: ClipCrossItem, unavailable: ReadonlySet<string>): CopyTarget {
  return {
    id: clip.id,
    title: clip.hook_text.trim() || "Klip tanpa judul",
    aspect: clip.aspect,
    hasMusic: Boolean(clip.audio?.music),
    rendered: clip.status === "rendered",
    blocked: renderLock(clip) ?? (usesUnavailableVideo(clip, unavailable) ? "video diarsipkan" : null),
  };
}

function groupTitle(clip: ClipCrossItem, current: boolean): string {
  if (current) return "Video ini";
  if (clip.project_id === null) return "Kompilasi";
  return clip.project_title?.trim() || "Video tanpa judul";
}

/** This video first, then the others as the list has them, and compilations last. */
function groupOrder(group: CopyGroup): number {
  if (group.current) return 0;
  return group.key === COMPILATION_KEY ? 2 : 1;
}

export function buildCopyGroups(
  clips: ClipCrossItem[],
  source: CopySource,
  unavailable: ReadonlySet<string>,
): CopyGroup[] {
  const candidates = clips.filter((clip) => clip.id !== source.clipId && clip.status !== "rejected");
  const groups = new Map<string, CopyGroup>();
  // Groups follow the list; the rows inside follow the rank the user knows from the other pages.
  for (const clip of candidates) {
    const key = clip.project_id ?? COMPILATION_KEY;
    if (groups.has(key)) continue;
    const current = clip.project_id !== null && clip.project_id === source.projectId;
    groups.set(key, { key, title: groupTitle(clip, current), current, targets: [] });
  }
  const byRank = [...candidates].sort(
    (a, b) => a.rank - b.rank || a.created_at.localeCompare(b.created_at),
  );
  for (const clip of byRank) {
    groups.get(clip.project_id ?? COMPILATION_KEY)?.targets.push(toTarget(clip, unavailable));
  }
  return [...groups.values()].sort((a, b) => groupOrder(a) - groupOrder(b));
}

/** What is ticked before the user touches anything: nothing here replaces music or outdates a video. */
export function defaultTicked(groups: CopyGroup[]): Set<string> {
  const own = groups.filter((group) => group.current).flatMap((group) => group.targets);
  return new Set(own.filter((t) => !t.hasMusic && !t.rendered && !t.blocked).map((t) => t.id));
}

export function targetLabel(target: CopyTarget): string {
  const notes = target.blocked
    ? [target.blocked]
    : [
        ...(target.hasMusic ? ["sudah ada musik"] : []),
        ...(target.rendered ? ["perlu render ulang"] : []),
      ];
  return [target.title, target.aspect, ...notes].join(LABEL_SEPARATOR);
}

/** The song and the three volumes of `source`; the effects stay those of `target`. */
export function mergeMusic(source: ClipAudio, target: ClipAudio): ClipAudio {
  return { ...source, sfx: target.sfx };
}

export function copyDoneMessage(count: number): string {
  return `Musik dipakai di ${count} klip.`;
}

export function undoDoneMessage({ restored, changed, locked, failed }: UndoCounts): string {
  const parts = [`${restored} klip dikembalikan.`];
  if (changed > 0) parts.push(`${changed} klip dilewati karena sudah diubah lagi.`);
  if (locked > 0) parts.push(`${locked} klip dilewati karena menunggu atau sedang dirender.`);
  if (failed > 0) parts.push(`${failed} klip gagal dikembalikan.`);
  return parts.join(" ");
}
