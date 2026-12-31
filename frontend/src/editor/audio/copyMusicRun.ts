import { fetchClip, patchClip, type ClipWithStyleOut } from "../../api/clips";
import { deepEqual } from "../doc";
import { audioFromClip, type ClipAudio } from "./clipAudio";
import { mergeMusic, renderLock, type CopyTarget, type UndoCounts } from "./copyTargets";

export interface CopiedClip {
  id: string;
  /** The clip's audio before the copy. */
  before: ClipAudio;
  /** Its audio as the server stored it: undo is only safe while the clip still has exactly this. */
  applied: ClipAudio;
}

export interface CopyResult {
  copied: CopiedClip[];
  /** Clip id to the reason, in the user's words. */
  failed: Record<string, string>;
  /** The failed clips that may simply go again. One that got its own music is not among them. */
  retry: string[];
}

export interface CopyHooks {
  /** 1-based number of the clip being worked on. */
  onStep: (index: number) => void;
  onSaved: (clip: ClipWithStyleOut) => void;
}

/** The clip got music the user has not seen yet; only a new tick by the user may replace it. */
class UnseenMusicError extends Error {}

async function copyToOne(
  target: CopyTarget,
  source: ClipAudio,
  onSaved: CopyHooks["onSaved"],
): Promise<CopiedClip> {
  // Read again right before writing: `audio` is saved whole, so a stale copy would undo newer edits.
  const clip = await fetchClip(target.id);
  const lock = renderLock(clip);
  if (lock) throw new Error(`Klip ini ${lock}.`);
  const before = audioFromClip(clip.audio);
  if (before.music && !target.hasMusic) {
    throw new UnseenMusicError("Klip ini sekarang sudah punya musik. Centang bila ingin menggantinya.");
  }
  const saved = await patchClip(target.id, { audio: mergeMusic(source, before) });
  onSaved(saved);
  return { id: target.id, before, applied: audioFromClip(saved.audio) };
}

/** One clip after another; a clip that fails is reported and the rest still get their music. */
export async function copyMusicTo(
  targets: CopyTarget[],
  source: ClipAudio,
  hooks: CopyHooks,
): Promise<CopyResult> {
  const result: CopyResult = { copied: [], failed: {}, retry: [] };
  for (const [index, target] of targets.entries()) {
    hooks.onStep(index + 1);
    try {
      result.copied.push(await copyToOne(target, source, hooks.onSaved));
    } catch (err) {
      result.failed[target.id] = err instanceof Error ? err.message : "Musik gagal dipasang.";
      if (!(err instanceof UnseenMusicError)) result.retry.push(target.id);
    }
  }
  return result;
}

/** Adds a later round of copying to an earlier one, so that undo goes back to before the first. */
export function joinCopied(earlier: CopiedClip[], later: CopiedClip[]): CopiedClip[] {
  const joined = new Map(earlier.map((clip) => [clip.id, clip]));
  for (const clip of later) {
    const first = joined.get(clip.id);
    const untouchedBetween = first && deepEqual(first.applied, clip.before);
    joined.set(clip.id, untouchedBetween ? { ...clip, before: first.before } : clip);
  }
  return [...joined.values()];
}

async function undoOne(copied: CopiedClip, onSaved: CopyHooks["onSaved"]): Promise<keyof UndoCounts> {
  try {
    const clip = await fetchClip(copied.id);
    if (renderLock(clip)) return "locked";
    if (!deepEqual(audioFromClip(clip.audio), copied.applied)) return "changed";
    onSaved(await patchClip(copied.id, { audio: copied.before }));
    return "restored";
  } catch {
    // Counted and told to the user in the closing notice.
    return "failed";
  }
}

export async function undoCopy(
  copied: CopiedClip[],
  onSaved: CopyHooks["onSaved"],
): Promise<UndoCounts> {
  const counts: UndoCounts = { restored: 0, changed: 0, locked: 0, failed: 0 };
  for (const clip of copied) {
    counts[await undoOne(clip, onSaved)] += 1;
  }
  return counts;
}
