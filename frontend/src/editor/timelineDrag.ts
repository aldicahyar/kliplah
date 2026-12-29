import type { ClipPiece } from "../api/clips";
import type { NormalizedPiece, TranscriptSentence } from "../lib/clipPreview";
import { MIN_PIECE_SEC, toPatchPieces } from "../lib/clipTrim";
import { canMergeWithNext } from "../lib/layoutEdit";
import { MIN_OVERLAY_SEC } from "../lib/overlayEdit";
import { MIN_LINE_SEC } from "../lib/subtitleEdit";
import { dragAudio } from "./audio/audioDrag";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "./doc";
import {
  isSourceLabelWindowHidden,
  readSourceLabel,
  SOURCE_LABEL_MIN_DURATION_S,
  sourceLabelWindow,
} from "./sourceLabel";
import type { LaneId } from "./timeline/EditorTimeline";
import { TABLE as VIDEO_FX_TABLE } from "./videoEffects";

export const SNAP_PX = 8;
export const DRAG_THRESHOLD_PX = 3;
export const SOURCE_CONTEXT_SEC = 15;

const EPS = 1e-6;

export type DragKind = "move" | "start" | "end" | "clipStart" | "clipEnd";

export type DragBlockKind =
  | "hook"
  | "overlay"
  | "line"
  | "part"
  | "piece"
  | "effect"
  | "sfx"
  | "music"
  | "source";

export interface DragTarget {
  lane: LaneId;
  kind: DragKind;
  blockKind: DragBlockKind;
  id: string;
  songDuration?: number | null;
}

export interface SnapConfig {
  points: number[];
  pxPerSec: number;
  enabled: boolean;
}

export interface DragActionResult {
  action: EditAction;
  snappedTo: number | null;
  noop: boolean;
}

export interface SourceContextResult {
  leadSec: number;
  trailSec: number;
  minStart: number;
  maxEnd: number;
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function dedupeSorted(values: number[]): number[] {
  const sorted = values
    .filter((v) => Number.isFinite(v))
    .map(r3)
    .sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length === 0 || Math.abs(v - out[out.length - 1]) > 1e-4) {
      out.push(v);
    }
  }
  return out;
}

/** Blocks that follow the clip and can only be selected. */
export type FixedBlockKind = "logo";

export function isFixedBlock(kind: DragBlockKind | FixedBlockKind): kind is FixedBlockKind {
  return kind === "logo";
}

export function dragKindsFor(
  blockKind: DragBlockKind | FixedBlockKind,
  index: number,
  doc: EditDoc,
  _ctx: DocContext,
): { move: boolean; start: boolean; end: boolean } {
  switch (blockKind) {
    case "overlay":
    case "line":
    case "effect":
    case "music":
    case "source":
      return { move: true, start: true, end: true };
    case "sfx":
      return { move: true, start: false, end: false };
    case "hook":
      return { move: false, start: false, end: true };
    case "part":
      return {
        move: false,
        start: canMergeWithNext(doc.layout_segments, index - 1),
        end: canMergeWithNext(doc.layout_segments, index),
      };
    case "piece":
      if (doc.pieces.length === 0) return { move: false, start: false, end: false };
      return {
        move: false,
        start: index === 0,
        end: index === doc.pieces.length - 1,
      };
    default:
      return { move: false, start: false, end: false };
  }
}

export function hitZone(offsetX: number, widthPx: number): "start" | "end" | "body" {
  const safeW = Math.max(1, widthPx);
  const zonePx = safeW < 18 ? safeW / 3 : 6;
  if (offsetX <= zonePx) return "start";
  if (offsetX >= safeW - zonePx) return "end";
  return "body";
}

export function sentenceOutputTimes(
  sentences: TranscriptSentence[],
  pieces: NormalizedPiece[],
): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const p of pieces) {
    const span = Math.max(0, p.end - p.start);
    for (const s of sentences) {
      if (s.start >= p.start - EPS && s.start <= p.end + EPS) {
        out.push(acc + (s.start - p.start));
      }
      if (s.end >= p.start - EPS && s.end <= p.end + EPS) {
        out.push(acc + (s.end - p.start));
      }
    }
    acc += span;
  }
  return dedupeSorted(out);
}

function hookDurationSec(doc: EditDoc, duration: number): number {
  const hookCfg = doc.style.hook as Record<string, unknown> | undefined;
  if (hookCfg?.enabled === false || !doc.hook_text.trim()) return 0;
  if (hookCfg?.duration === "full") return duration;
  if (typeof hookCfg?.duration === "number") {
    return Math.min(duration, Math.max(0.2, hookCfg.duration));
  }
  return Math.min(duration, 3);
}

export function snapPoints(
  doc: EditDoc,
  ctx: DocContext,
  playerTime: number,
  target: DragTarget,
  sentenceTimes: number[],
  sourceLabelText: string,
): number[] {
  const pts: number[] = [0, ctx.duration, playerTime, ...ctx.boundaries, ...sentenceTimes];

  const hookDur = hookDurationSec(doc, ctx.duration);
  if (hookDur > 0 && target.blockKind !== "hook") {
    pts.push(0, hookDur);
  }

  for (const o of doc.overlays) {
    if (target.blockKind === "overlay" && target.id === o.id) continue;
    pts.push(o.start, o.end);
  }

  for (const ef of doc.effects) {
    if (target.blockKind === "effect" && target.id === ef.id) continue;
    pts.push(ef.start, ef.end);
  }

  for (const sf of doc.audio.sfx) {
    if (target.blockKind === "sfx" && target.id === sf.id) continue;
    pts.push(sf.start);
  }

  if (doc.audio.music && target.blockKind !== "music") {
    pts.push(doc.audio.music.start, doc.audio.music.end ?? ctx.duration);
  }

  if (doc.source_label_on && sourceLabelText && target.blockKind !== "source") {
    const sourceStyle = readSourceLabel(doc.style, ctx.projectStyle);
    if (!isSourceLabelWindowHidden(sourceStyle, ctx.duration)) {
      const sourceWin = sourceLabelWindow(sourceStyle, ctx.duration);
      pts.push(sourceWin.start, sourceWin.end);
    }
  }

  for (const l of doc.subtitles) {
    if (target.blockKind === "line" && Number(target.id) === l.id) continue;
    pts.push(l.start, l.end);
  }

  doc.layout_segments.forEach((seg, index) => {
    if (target.blockKind === "part") {
      const draggedIdx = Number(target.id);
      if (target.kind === "start" && (index === draggedIdx || index === draggedIdx - 1)) {
        if (index === draggedIdx) {
          pts.push(seg.end);
        } else {
          pts.push(seg.start);
        }
        return;
      }
      if (target.kind === "end" && (index === draggedIdx || index === draggedIdx + 1)) {
        if (index === draggedIdx) {
          pts.push(seg.start);
        } else {
          pts.push(seg.end);
        }
        return;
      }
    }
    pts.push(seg.start, seg.end);
  });

  let acc = 0;
  doc.pieces.forEach((p, index) => {
    const start = acc;
    const end = acc + Math.max(0, p.end - p.start);
    acc = end;
    if (target.blockKind === "piece" && Number(target.id) === index) return;
    pts.push(start, end);
  });

  return dedupeSorted(pts);
}

export function snapTime(
  t: number,
  points: number[],
  pxPerSec: number,
  enabled: boolean,
): { t: number; snappedTo: number | null } {
  if (!enabled || points.length === 0 || pxPerSec <= 0) {
    return { t, snappedTo: null };
  }
  const tol = SNAP_PX / pxPerSec;

  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid] < t) lo = mid + 1;
    else hi = mid;
  }

  let best: number | null = null;
  let bestDist = Infinity;
  for (const idx of [lo - 1, lo, lo + 1]) {
    if (idx < 0 || idx >= points.length) continue;
    const d = Math.abs(points[idx] - t);
    if (d <= tol + 1e-9 && d < bestDist) {
      bestDist = d;
      best = points[idx];
    }
  }

  if (best === null) return { t, snappedTo: null };
  return { t: best, snappedTo: best };
}

function snapMoveRange(
  rawStart: number,
  len: number,
  minStart: number,
  maxStart: number,
  snap: SnapConfig,
): { start: number; snappedTo: number | null } {
  const clampedStart = clamp(rawStart, minStart, maxStart);
  const startSnap = snapTime(clampedStart, snap.points, snap.pxPerSec, snap.enabled);
  const endSnap = snapTime(clampedStart + len, snap.points, snap.pxPerSec, snap.enabled);

  if (startSnap.snappedTo !== null && endSnap.snappedTo !== null) {
    const dStart = Math.abs(startSnap.snappedTo - clampedStart);
    const dEnd = Math.abs(endSnap.snappedTo - (clampedStart + len));
    if (dStart <= dEnd) {
      return {
        start: r3(clamp(startSnap.t, minStart, maxStart)),
        snappedTo: startSnap.snappedTo,
      };
    }
    return {
      start: r3(clamp(endSnap.t - len, minStart, maxStart)),
      snappedTo: endSnap.snappedTo,
    };
  }
  if (startSnap.snappedTo !== null) {
    return {
      start: r3(clamp(startSnap.t, minStart, maxStart)),
      snappedTo: startSnap.snappedTo,
    };
  }
  if (endSnap.snappedTo !== null) {
    return {
      start: r3(clamp(endSnap.t - len, minStart, maxStart)),
      snappedTo: endSnap.snappedTo,
    };
  }
  return { start: r3(clampedStart), snappedTo: null };
}

function dragSource(
  target: DragTarget,
  deltaSec: number,
  startDoc: EditDoc,
  ctx: DocContext,
  snap: SnapConfig,
  wrap: (action: EditAction, snappedTo: number | null) => DragActionResult,
): DragActionResult | null {
  const sourceStyle = readSourceLabel(startDoc.style, ctx.projectStyle);
  if (isSourceLabelWindowHidden(sourceStyle, ctx.duration)) return null;
  const orig = sourceLabelWindow(sourceStyle, ctx.duration);
  const origStart = r3(orig.start);
  const origEnd = r3(orig.end);

  let start = origStart;
  let end = origEnd;
  let snappedTo: number | null = null;

  if (target.kind === "move") {
    const len = r3(origEnd - origStart);
    const maxStart = Math.max(0, r3(ctx.duration - len));
    const moved = snapMoveRange(origStart + deltaSec, len, 0, maxStart, snap);
    start = moved.start;
    end = r3(Math.min(ctx.duration, start + len));
    snappedTo = moved.snappedTo;
  } else if (target.kind === "start") {
    const maxStart = Math.max(0, r3(origEnd - SOURCE_LABEL_MIN_DURATION_S));
    const raw = clamp(origStart + deltaSec, 0, maxStart);
    const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
    start = r3(clamp(s.t, 0, maxStart));
    snappedTo = s.snappedTo;
  } else if (target.kind === "end") {
    const minEnd = Math.min(ctx.duration, r3(origStart + SOURCE_LABEL_MIN_DURATION_S));
    const raw = clamp(origEnd + deltaSec, minEnd, ctx.duration);
    const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
    end = r3(clamp(s.t, minEnd, ctx.duration));
    snappedTo = s.snappedTo;
  } else {
    return null;
  }

  const action: EditAction = { type: "setSourceLabel", patch: { timing: "custom", start, end } };
  // Keep relative modes (full/start/end) untouched when a clamped edge produces no window change.
  if (Math.abs(start - origStart) < EPS && Math.abs(end - origEnd) < EPS) {
    return { action, snappedTo, noop: true };
  }
  return wrap(action, snappedTo);
}

export function dragToAction(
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

  if (target.blockKind === "overlay") {
    const orig = startDoc.overlays.find((o) => o.id === target.id);
    if (!orig) return null;
    if (target.kind === "move") {
      const len = r3(orig.end - orig.start);
      const maxStart = Math.max(0, r3(ctx.duration - len));
      const { start, snappedTo } = snapMoveRange(orig.start + deltaSec, len, 0, maxStart, snap);
      const end = r3(Math.min(ctx.duration, start + len));
      return wrap({ type: "updateOverlay", id: orig.id, patch: { start, end } }, snappedTo);
    }
    if (target.kind === "start") {
      const maxStart = Math.max(0, r3(orig.end - MIN_OVERLAY_SEC));
      const raw = clamp(orig.start + deltaSec, 0, maxStart);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const start = r3(clamp(s.t, 0, maxStart));
      return wrap({ type: "updateOverlay", id: orig.id, patch: { start } }, s.snappedTo);
    }
    if (target.kind === "end") {
      const minEnd = Math.min(ctx.duration, r3(orig.start + MIN_OVERLAY_SEC));
      const raw = clamp(orig.end + deltaSec, minEnd, ctx.duration);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const end = r3(clamp(s.t, minEnd, ctx.duration));
      return wrap({ type: "updateOverlay", id: orig.id, patch: { end } }, s.snappedTo);
    }
    return null;
  }

  if (target.blockKind === "line") {
    const id = Number(target.id);
    const idx = startDoc.subtitles.findIndex((l) => l.id === id);
    if (idx === -1) return null;
    const orig = startDoc.subtitles[idx];
    const minBound = idx > 0 ? startDoc.subtitles[idx - 1].end : 0;
    const maxBound =
      idx < startDoc.subtitles.length - 1
        ? startDoc.subtitles[idx + 1].start
        : Math.max(0, ctx.duration);

    if (target.kind === "move") {
      const len = r3(orig.end - orig.start);
      const maxStart = r3(maxBound - len);
      if (maxStart < minBound) return null;
      const { start, snappedTo } = snapMoveRange(
        orig.start + deltaSec,
        len,
        minBound,
        maxStart,
        snap,
      );
      return wrap({ type: "moveLine", id, start }, snappedTo);
    }
    if (target.kind === "start") {
      const maxStart = Math.max(minBound, r3(orig.end - MIN_LINE_SEC));
      const raw = clamp(orig.start + deltaSec, minBound, maxStart);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const start = r3(clamp(s.t, minBound, maxStart));
      return wrap({ type: "updateLine", id, start }, s.snappedTo);
    }
    if (target.kind === "end") {
      const minEnd = Math.min(maxBound, r3(orig.start + MIN_LINE_SEC));
      const raw = clamp(orig.end + deltaSec, minEnd, maxBound);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const end = r3(clamp(s.t, minEnd, maxBound));
      return wrap({ type: "updateLine", id, end }, s.snappedTo);
    }
    return null;
  }

  if (target.blockKind === "hook" && target.kind === "end") {
    const hookCfg = startDoc.style.hook as Record<string, unknown> | undefined;
    const origDur =
      hookCfg?.duration === "full"
        ? ctx.duration
        : typeof hookCfg?.duration === "number"
          ? hookCfg.duration
          : Math.min(ctx.duration, 3);
    const maxDur = Math.min(60, ctx.duration);
    const minDur = Math.min(0.5, maxDur);
    const raw = clamp(origDur + deltaSec, minDur, maxDur);
    const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
    const val = r3(clamp(s.t, minDur, maxDur));
    return wrap({ type: "setStyle", path: ["hook", "duration"], value: val }, s.snappedTo);
  }

  if (target.blockKind === "part" && (target.kind === "start" || target.kind === "end")) {
    const idx = Number(target.id);
    const boundaryIdx = target.kind === "start" ? idx - 1 : idx;
    if (!canMergeWithNext(startDoc.layout_segments, boundaryIdx)) return null;
    const seg = startDoc.layout_segments[boundaryIdx];
    const raw = seg.end + deltaSec;
    const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
    const t = r3(s.t);
    return wrap({ type: "moveBoundary", index: boundaryIdx, t }, s.snappedTo);
  }

  if (target.blockKind === "effect") {
    const idx = startDoc.effects.findIndex((e) => e.id === target.id);
    if (idx === -1) return null;
    const orig = startDoc.effects[idx];
    const minLen = VIDEO_FX_TABLE.zoom.min_len;
    const prevEnd = idx > 0 ? startDoc.effects[idx - 1].end : 0;
    const nextStart =
      idx < startDoc.effects.length - 1 ? startDoc.effects[idx + 1].start : ctx.duration;

    if (target.kind === "move") {
      const len = r3(orig.end - orig.start);
      const maxStart = r3(nextStart - len);
      if (maxStart < prevEnd - EPS) return null;
      const { start, snappedTo } = snapMoveRange(
        orig.start + deltaSec,
        len,
        prevEnd,
        maxStart,
        snap,
      );
      const end = r3(Math.min(nextStart, start + len));
      return wrap({ type: "setZoomTimes", id: orig.id, start, end }, snappedTo);
    }
    if (target.kind === "start") {
      const maxStart = Math.max(prevEnd, r3(orig.end - minLen));
      const raw = clamp(orig.start + deltaSec, prevEnd, maxStart);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const start = r3(clamp(s.t, prevEnd, maxStart));
      return wrap({ type: "setZoomTimes", id: orig.id, start, end: orig.end }, s.snappedTo);
    }
    if (target.kind === "end") {
      const minEnd = Math.min(nextStart, r3(orig.start + minLen));
      const raw = clamp(orig.end + deltaSec, minEnd, nextStart);
      const s = snapTime(raw, snap.points, snap.pxPerSec, snap.enabled);
      const end = r3(clamp(s.t, minEnd, nextStart));
      return wrap({ type: "setZoomTimes", id: orig.id, start: orig.start, end }, s.snappedTo);
    }
    return null;
  }

  if (target.blockKind === "sfx" || target.blockKind === "music") {
    return dragAudio(target, deltaSec, startDoc, ctx, snap);
  }

  if (target.blockKind === "source") {
    return dragSource(target, deltaSec, startDoc, ctx, snap, wrap);
  }

  return null;
}

export function sourceContext(
  pieces: NormalizedPiece[],
  sourceDuration: number | null,
  ranges: number[][] | null | undefined,
): SourceContextResult {
  if (pieces.length === 0) {
    return { leadSec: 0, trailSec: 0, minStart: 0, maxEnd: 0 };
  }
  const firstStart = pieces[0].start;
  const lastEnd = pieces[pieces.length - 1].end;

  if (ranges === undefined) {
    return {
      leadSec: 0,
      trailSec: 0,
      minStart: r3(firstStart),
      maxEnd: r3(lastEnd),
    };
  }

  let rangeMin = 0;
  let rangeMax = sourceDuration ?? lastEnd;
  if (Array.isArray(ranges) && ranges.length > 0) {
    const startRange = ranges.find(
      (r) => r.length >= 2 && firstStart >= r[0] - EPS && firstStart <= r[1] + EPS,
    );
    rangeMin = startRange ? Math.max(0, startRange[0]) : firstStart;

    const endRange = ranges.find(
      (r) => r.length >= 2 && lastEnd >= r[0] - EPS && lastEnd <= r[1] + EPS,
    );
    rangeMax = endRange ? Math.min(rangeMax, endRange[1]) : lastEnd;
  }

  const minStart = r3(Math.max(0, rangeMin, firstStart - SOURCE_CONTEXT_SEC));
  const maxEnd =
    sourceDuration === null
      ? r3(lastEnd)
      : r3(Math.min(sourceDuration, rangeMax, lastEnd + SOURCE_CONTEXT_SEC));

  return {
    leadSec: r3(Math.max(0, firstStart - minStart)),
    trailSec: r3(Math.max(0, maxEnd - lastEnd)),
    minStart,
    maxEnd,
  };
}

export function dragToPieces(
  kind: "clipStart" | "clipEnd",
  deltaSec: number,
  pieces: ClipPiece[],
  context: SourceContextResult,
  sentences: TranscriptSentence[],
  snap: { pxPerSec: number; enabled: boolean },
): { pieces: ClipPiece[]; snappedTo: number | null } | null {
  if (pieces.length === 0) return null;
  const normalized: NormalizedPiece[] = pieces.map((p) => ({
    projectId: p.project_id,
    start: p.start,
    end: p.end,
  }));

  if (kind === "clipStart") {
    const first = normalized[0];
    const maxStart = r3(first.end - MIN_PIECE_SEC);
    if (maxStart < context.minStart) return null;
    const raw = clamp(first.start + deltaSec, context.minStart, maxStart);
    const pts = dedupeSorted(sentences.map((s) => s.start));
    const s = snapTime(raw, pts, snap.pxPerSec, snap.enabled);
    const nextStart = r3(clamp(s.t, context.minStart, maxStart));
    const nextNorm = normalized.map((p, i) => (i === 0 ? { ...p, start: nextStart } : p));
    return {
      pieces: toPatchPieces(pieces, nextNorm),
      snappedTo: s.snappedTo,
    };
  }

  const lastIdx = normalized.length - 1;
  const last = normalized[lastIdx];
  const minEnd = r3(last.start + MIN_PIECE_SEC);
  if (context.maxEnd < minEnd) return null;
  const raw = clamp(last.end + deltaSec, minEnd, context.maxEnd);
  const pts = dedupeSorted(sentences.map((s) => s.end));
  const s = snapTime(raw, pts, snap.pxPerSec, snap.enabled);
  const nextEnd = r3(clamp(s.t, minEnd, context.maxEnd));
  const nextNorm = normalized.map((p, i) => (i === lastIdx ? { ...p, end: nextEnd } : p));
  return {
    pieces: toPatchPieces(pieces, nextNorm),
    snappedTo: s.snappedTo,
  };
}

export function packRows(blocks: { start: number; end: number }[]): number[] {
  const indexed = blocks.map((b, i) => ({ start: b.start, end: b.end, i }));
  indexed.sort((a, b) => a.start - b.start || a.end - b.end);
  const rowEnds: number[] = [];
  const rows = new Array<number>(blocks.length).fill(0);

  for (const item of indexed) {
    let placed = -1;
    for (let r = 0; r < rowEnds.length; r += 1) {
      if (rowEnds[r] <= item.start + EPS) {
        placed = r;
        rowEnds[r] = item.end;
        break;
      }
    }
    if (placed === -1) {
      placed = rowEnds.length;
      rowEnds.push(item.end);
    }
    rows[item.i] = placed;
  }

  return rows;
}
