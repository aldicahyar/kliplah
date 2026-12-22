import type { ClipPiece } from "../api/clips";
import { normalizeClipPieces } from "../lib/clipPreview";
import { MIN_PIECE_SEC, toPatchPieces } from "../lib/clipTrim";
import { SFX_END_MARGIN_S } from "./audio/clipAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "./doc";
import type { Selection } from "./selection";

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function canApplyAction(
  doc: EditDoc,
  action: EditAction | null,
  ctx: DocContext,
): boolean {
  return action !== null && reduceDoc(doc, action, ctx) !== doc;
}

export function splitCommand(
  selection: Selection,
  doc: EditDoc,
  ctx: DocContext,
  t: number,
  newId?: string,
): EditAction | null {
  let action: EditAction | null = null;
  if (!selection || selection.kind === "part") {
    action = { type: "splitPartAt", t };
  } else if (selection.kind === "overlay") {
    action = {
      type: "splitOverlayAt",
      id: selection.id,
      t,
      ...(newId ? { newId } : {}),
    };
  } else if (selection.kind === "line") {
    action = { type: "splitLineAt", id: selection.id, t };
  } else if (selection.kind === "effect") {
    action = {
      type: "splitZoomAt",
      id: selection.id,
      t,
      ...(newId ? { newId } : {}),
    };
  } else {
    return null;
  }
  return canApplyAction(doc, action, ctx) ? action : null;
}

export function trimEdgeCommand(
  edge: "start" | "end",
  selection: Selection,
  doc: EditDoc,
  ctx: DocContext,
  t: number,
  projectId: string,
): { action: EditAction } | { pieces: ClipPiece[] } | null {
  if (!selection) return null;

  if (selection.kind === "overlay") {
    const action: EditAction = {
      type: "updateOverlay",
      id: selection.id,
      patch: edge === "start" ? { start: r3(t) } : { end: r3(t) },
    };
    return canApplyAction(doc, action, ctx) ? { action } : null;
  }

  if (selection.kind === "effect") {
    const cur = doc.effects.find((e) => e.id === selection.id);
    if (!cur) return null;
    const action: EditAction =
      edge === "start"
        ? { type: "setZoomTimes", id: selection.id, start: r3(t), end: cur.end }
        : { type: "setZoomTimes", id: selection.id, start: cur.start, end: r3(t) };
    return canApplyAction(doc, action, ctx) ? { action } : null;
  }

  if (selection.kind === "line") {
    const action: EditAction =
      edge === "start"
        ? { type: "updateLine", id: selection.id, start: r3(t) }
        : { type: "updateLine", id: selection.id, end: r3(t) };
    return canApplyAction(doc, action, ctx) ? { action } : null;
  }

  if (selection.kind === "hook") {
    if (edge !== "end") return null;
    const maxDur = Math.min(60, ctx.duration);
    const minDur = Math.min(0.5, maxDur);
    const val = r3(Math.max(minDur, Math.min(maxDur, t)));
    const action: EditAction = { type: "setStyle", path: ["hook", "duration"], value: val };
    return canApplyAction(doc, action, ctx) ? { action } : null;
  }

  if (selection.kind === "part") {
    const index = edge === "start" ? selection.index - 1 : selection.index;
    if (index < 0 || index >= doc.layout_segments.length - 1) return null;
    const action: EditAction = { type: "moveBoundary", index, t: r3(t) };
    return canApplyAction(doc, action, ctx) ? { action } : null;
  }

  if (selection.kind === "video") {
    const norm = normalizeClipPieces(doc.pieces, projectId);
    if (norm.length === 0) return null;

    if (edge === "start") {
      const firstEndOut = ctx.boundaries.length > 0 ? ctx.boundaries[0] : ctx.duration;
      if (t < 0 || t >= firstEndOut - 1e-6) return null;
      const newStart = r3(norm[0].start + t);
      if (norm[0].end - newStart < MIN_PIECE_SEC - 1e-6) return null;
      if (Math.abs(newStart - norm[0].start) < 1e-6) return null;
      const nextNorm = norm.map((p, i) => (i === 0 ? { ...p, start: newStart } : p));
      return { pieces: toPatchPieces(doc.pieces, nextNorm) };
    }

    const lastIdx = norm.length - 1;
    const lastStartOut = norm.length > 1 ? ctx.boundaries[norm.length - 2] : 0;
    if (t <= lastStartOut + 1e-6 || t > ctx.duration + 1e-6) return null;
    const newEnd = r3(norm[lastIdx].start + (t - lastStartOut));
    if (newEnd - norm[lastIdx].start < MIN_PIECE_SEC - 1e-6) return null;
    if (Math.abs(newEnd - norm[lastIdx].end) < 1e-6) return null;
    const nextNorm = norm.map((p, i) => (i === lastIdx ? { ...p, end: newEnd } : p));
    return { pieces: toPatchPieces(doc.pieces, nextNorm) };
  }

  return null;
}

const DUPLICATE_SFX_OFFSET_S = 0.5;

export function removeCommand(selection: Selection): EditAction | null {
  if (!selection) return null;
  if (selection.kind === "overlay") return { type: "removeOverlay", id: selection.id };
  if (selection.kind === "effect") return { type: "removeEffect", id: selection.id };
  if (selection.kind === "transition") {
    return { type: "setTransition", index: selection.index, transition: null };
  }
  if (selection.kind === "line") return { type: "removeLine", id: selection.id };
  if (selection.kind === "sfx") return { type: "removeSfx", id: selection.id };
  if (selection.kind === "music") return { type: "removeMusic" };
  return null;
}

export function duplicateCommand(
  selection: Selection,
  doc: EditDoc,
  ctx: DocContext,
  newId: string,
): EditAction | null {
  if (!selection) return null;
  if (selection.kind === "effect") {
    const action: EditAction = { type: "duplicateZoom", id: selection.id, newId };
    return canApplyAction(doc, action, ctx) ? action : null;
  }
  if (selection.kind === "sfx") {
    const orig = doc.audio.sfx.find((s) => s.id === selection.id);
    if (!orig) return null;
    const maxStart = Math.max(0, r3(ctx.duration - SFX_END_MARGIN_S));
    const start = r3(Math.min(maxStart, orig.start + DUPLICATE_SFX_OFFSET_S));
    const action: EditAction = { type: "duplicateSfx", id: orig.id, newId, start };
    return canApplyAction(doc, action, ctx) ? action : null;
  }
  if (selection.kind !== "overlay") return null;
  const orig = doc.overlays.find((o) => o.id === selection.id);
  if (!orig) return null;
  const len = r3(orig.end - orig.start);
  const start = orig.end + len <= ctx.duration + 1e-6 ? r3(orig.end) : orig.start;
  const action: EditAction = { type: "duplicateOverlay", id: orig.id, newId, start };
  return canApplyAction(doc, action, ctx) ? action : null;
}
