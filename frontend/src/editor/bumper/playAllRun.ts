import { fetchBumperPreview } from "../../api/bumper";
import { ApiError } from "../../api/client";
import type { ClipPiece } from "../../api/clips";
import type { UseClipPlaybackResult } from "../../lib/useClipPlayback";
import { teaserStart, type BumperPosition, type Bumpers, type BumperSpec } from "./bumperDoc";

export type PlayAllPhase = "idle" | "preparing" | "intro" | "clip" | "outro";

export type Player = Pick<
  UseClipPlaybackResult,
  "playing" | "isEnded" | "outTime" | "looping" | "setLooping" | "seek" | "pause" | "prefs"
>;

export interface PlayAllArgs {
  clipId: string;
  bumpers: Bumpers | null;
  pieces: ClipPiece[];
  docRevision: string;
  category: string;
  /** Nothing can be saved, and there is nothing left to save. */
  locked: boolean;
  /** Something else wants the stage or makes a sound. */
  interrupted: boolean;
  playback: Player;
  flushNow: () => Promise<boolean>;
  /** Clears the stage and stops other sounds. */
  onStart: () => void;
}

/** One time through; the place and the document it was started in say when it is over. */
export interface Run {
  phase: Exclude<PlayAllPhase, "idle">;
  clipId: string;
  scene: string;
  wasLooping: boolean;
  introUrl: string | null;
  outroUrl: string | null;
  /** The part of the clip that is shown first, in seconds of the clip. */
  teaser: { start: number; end: number } | null;
}

/** "yield" leaves the clip playing, because the user has just started it. */
export type Move = "stay" | "stop" | "yield" | "clip" | "outro" | "finish";

export const TEASER_GONE = "Momen cuplikan sudah terpangkas dari klip. Pilih lagi.";
const NOT_SAVED = "Perubahan belum tersimpan. Coba lagi.";
const NOT_MADE = "Bumper gagal disusun.";

export function isClipOnStage(run: Run): boolean {
  return run.phase === "clip" || (run.phase === "intro" && run.teaser !== null);
}

function afterClip(run: Run): Move {
  return run.outroUrl === null ? "finish" : "outro";
}

/** What the state of the player asks for; the ends of the bumpers themselves come from their videos. */
export function nextMove(run: Run, scene: string, interrupted: boolean, player: Player): Move {
  // The loop is switched off at the start, so here it is the user who wants to see the clip again and again.
  if (run.scene !== scene || interrupted || player.looping) return "stop";
  if (!isClipOnStage(run)) return player.playing ? "yield" : "stay";
  if (run.phase === "clip") return player.isEnded ? afterClip(run) : "stay";
  // A teaser of the last seconds ends with the clip, which may stop just before its end.
  const teaserOver = player.isEnded || (run.teaser !== null && player.outTime >= run.teaser.end);
  return teaserOver ? "clip" : "stay";
}

/** Where the teaser is in the clip; null for another kind of intro. */
export function teaserPart(bumpers: Bumpers | null, pieces: ClipPiece[]): Run["teaser"] | "gone" {
  const intro = bumpers?.intro ?? null;
  if (intro?.kind !== "cuplikan") return null;
  const start = teaserStart(intro, pieces);
  return start === null ? "gone" : { start, end: start + intro.duration };
}

async function bumperUrl(
  clipId: string, position: BumperPosition, bumper: BumperSpec | null | undefined, signal: AbortSignal,
): Promise<string | null> {
  // A teaser is a part of the clip, which plays it itself.
  if (!bumper || bumper.kind === "cuplikan") return null;
  return (await fetchBumperPreview(clipId, position, bumper, signal)).url;
}

/** Saves the clip and has both bumpers made; an error says why not. */
export async function prepared({ clipId, bumpers, locked, flushNow }: PlayAllArgs, signal: AbortSignal) {
  if (!locked && !(await flushNow())) throw new Error(NOT_SAVED);
  signal.throwIfAborted();
  const [introUrl, outroUrl] = await Promise.all([
    bumperUrl(clipId, "intro", bumpers?.intro, signal),
    bumperUrl(clipId, "outro", bumpers?.outro, signal),
  ]);
  return { introUrl, outroUrl };
}

export function reasonOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error && error.message === NOT_SAVED ? NOT_SAVED : NOT_MADE;
}
