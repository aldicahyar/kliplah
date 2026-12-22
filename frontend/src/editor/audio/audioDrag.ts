import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../doc";
import type { DragActionResult, DragTarget, SnapConfig } from "../timelineDrag";
import { snapTime } from "../timelineDrag";
import {
  AUDIO_STEP_S,
  MUSIC_MIN_LEN_S,
  musicEnd,
  SFX_END_MARGIN_S,
  SONG_MIN_LEFT_S,
} from "./clipAudio";

const END_EPS_S = 0.0005;

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundToStep(t: number): number {
  return r3(Math.round(t / AUDIO_STEP_S) * AUDIO_STEP_S);
}

/**
 * Pure drag computation for SFX and Music blocks on the Audio lane.
 * Called from `dragToAction` in `timelineDrag.ts`.
 */
export function dragAudio(
  target: DragTarget,
  deltaSec: number,
  startDoc: EditDoc,
  ctx: DocContext,
  snap: SnapConfig,
): DragActionResult | null {
  const wrap = (action: EditAction, snappedTo: number | null): DragActionResult => ({
    action,
    snappedTo,
    noop: reduceDoc(startDoc, action, ctx) === startDoc,
  });

  if (target.blockKind === "sfx") {
    if (target.kind !== "move") return null;
    const orig = startDoc.audio.sfx.find((s) => s.id === target.id);
    if (!orig) return null;
    const maxStart = Math.max(0, r3(ctx.duration - SFX_END_MARGIN_S));
    const raw = clamp(orig.start + deltaSec, 0, maxStart);
    const snapped = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
    const start =
      snapped.snappedTo !== null
        ? r3(clamp(snapped.t, 0, maxStart))
        : r3(clamp(roundToStep(raw), 0, maxStart));
    return wrap({ type: "updateSfx", id: orig.id, patch: { start } }, snapped.snappedTo);
  }

  if (target.blockKind === "music") {
    const orig = startDoc.audio.music;
    if (!orig) return null;
    const curEnd = musicEnd(orig, ctx.duration);
    const len = Math.max(MUSIC_MIN_LEN_S, r3(curEnd - orig.start));

    if (target.kind === "move") {
      const maxStart = Math.max(0, r3(ctx.duration - len));
      const clampedStart = clamp(orig.start + deltaSec, 0, maxStart);
      const startSnap = snapTime(clampedStart, snap.points, snap.pxPerSec, snap.enabled);
      const endSnap = snapTime(clampedStart + len, snap.points, snap.pxPerSec, snap.enabled);
      let start = r3(clampedStart);
      let snappedTo: number | null = null;
      if (startSnap.snappedTo !== null && (endSnap.snappedTo === null || Math.abs(startSnap.snappedTo - clampedStart) <= Math.abs(endSnap.snappedTo - (clampedStart + len)))) {
        start = r3(clamp(startSnap.t, 0, maxStart));
        snappedTo = startSnap.snappedTo;
      } else if (endSnap.snappedTo !== null) {
        start = r3(clamp(endSnap.t - len, 0, maxStart));
        snappedTo = endSnap.snappedTo;
      }
      const nextEnd = r3(start + len);
      const endVal = nextEnd >= ctx.duration - END_EPS_S ? null : nextEnd;
      return wrap({ type: "updateMusic", patch: { start, end: endVal } }, snappedTo);
    }

    if (target.kind === "start") {
      const songDur = target.songDuration;
      if (typeof songDur !== "number" || !Number.isFinite(songDur)) return null;
      const minStartByOffset = orig.start - orig.offset;
      const maxStartByOffset = orig.start + (songDur - SONG_MIN_LEFT_S - orig.offset);
      const maxStartByLen = curEnd - MUSIC_MIN_LEN_S;
      const minStart = Math.max(0, minStartByOffset);
      const maxStart = Math.max(minStart, Math.min(maxStartByOffset, maxStartByLen));
      const raw = clamp(orig.start + deltaSec, minStart, maxStart);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const nextStart = r3(clamp(s.t, minStart, maxStart));
      const shift = nextStart - orig.start;
      const maxOffset = Math.max(0, r3(songDur - SONG_MIN_LEFT_S));
      const nextOffset = r3(clamp(orig.offset + shift, 0, maxOffset));
      return wrap({ type: "updateMusic", patch: { start: nextStart, offset: nextOffset } }, s.snappedTo);
    }

    if (target.kind === "end") {
      const minEnd = Math.min(ctx.duration, r3(orig.start + MUSIC_MIN_LEN_S));
      const raw = clamp(curEnd + deltaSec, minEnd, ctx.duration);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const nextEnd = r3(clamp(s.t, minEnd, ctx.duration));
      const endVal = nextEnd >= ctx.duration - END_EPS_S ? null : nextEnd;
      return wrap({ type: "updateMusic", patch: { end: endVal } }, s.snappedTo);
    }
  }

  return null;
}
