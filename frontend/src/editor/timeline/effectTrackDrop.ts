import type { DragEvent } from "react";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { zoomAddability } from "../doc";
import {
  EFFECT_MIME,
  EFFECT_ZOOM_MIME,
  formatZoomScale,
  parseEffectDragPayload,
} from "../effectUi";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import {
  hasZoomPan,
  TRANSITION_DEFAULT_DURATION,
  ZOOM_MOTION_LABELS,
  type ZoomEffect,
  type ZoomMotion,
} from "../videoEffects";

const DROP_JOIN_SNAP_PX = 24;
const DROP_JOIN_TIE_EPS = 1e-6;

export interface EffectTimelineBlock {
  lane: "efek";
  kind: "effect";
  id: string;
  index: number;
  start: number;
  end: number;
  label: string;
  accessibleName: string;
  motion: ZoomMotion;
  hasPan?: boolean;
  selection: Selection;
}

export function buildEfekBlocks(effects: ReadonlyArray<ZoomEffect>): EffectTimelineBlock[] {
  return effects.map((eff, index) => {
    const scaleStr = formatZoomScale(eff.scale);
    const label = `Zoom ${scaleStr}x`;
    const motionLabel = ZOOM_MOTION_LABELS[eff.motion].toLowerCase();
    const pan = hasZoomPan(eff);
    return {
      lane: "efek",
      kind: "effect",
      id: eff.id,
      index,
      start: eff.start,
      end: eff.end,
      label,
      accessibleName: `${label}, ${motionLabel}${pan ? ", geser pusat" : ""}`,
      motion: eff.motion,
      hasPan: pan,
      selection: { kind: "effect", id: eff.id },
    };
  });
}

function findNearestJoinInRadius(
  e: DragEvent<HTMLElement>,
  doc: EditDoc,
  duration: number,
  leadPx: number,
  pxPerSec: number,
): number | null {
  if (doc.layout_segments.length < 2) return null;
  const rect = e.currentTarget.getBoundingClientRect();
  const safePxPerSec = Math.max(1, pxPerSec);
  const tDrop = Math.max(
    0,
    Math.min(duration, (e.clientX - rect.left - leadPx) / safePxPerSec),
  );
  let bestIdx: number | null = null;
  let bestDistPx = Infinity;
  for (let i = 1; i < doc.layout_segments.length; i += 1) {
    const distPx = Math.abs(doc.layout_segments[i].start - tDrop) * safePxPerSec;
    if (distPx <= DROP_JOIN_SNAP_PX && distPx < bestDistPx - DROP_JOIN_TIE_EPS) {
      bestDistPx = distPx;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function isTransitionDragEvent(e: DragEvent<HTMLElement>): boolean {
  const types = e.dataTransfer?.types;
  if (!types || !types.includes(EFFECT_MIME)) return false;
  if (types.includes(EFFECT_ZOOM_MIME)) return false;
  const raw = e.dataTransfer?.getData(EFFECT_MIME);
  if (raw) {
    const parsed = parseEffectDragPayload(raw);
    if (parsed) return parsed.kind === "transition";
  }
  return true;
}

export function handleEfekTrackDragOver(
  e: DragEvent<HTMLElement>,
  lane: "efek" | "bingkai",
  doc: EditDoc,
  duration: number,
  leadPx: number,
  pxPerSec: number,
  locked: boolean,
  trimPending: boolean,
  onHoverJoin?: (idx: number | null) => void,
): void {
  if (locked || trimPending) return;
  if (!e.dataTransfer?.types?.includes(EFFECT_MIME)) return;
  e.preventDefault();
  if (lane === "efek" && isTransitionDragEvent(e)) {
    onHoverJoin?.(findNearestJoinInRadius(e, doc, duration, leadPx, pxPerSec));
  } else {
    onHoverJoin?.(null);
  }
}

export function handleEfekTrackDrop(
  e: DragEvent<HTMLElement>,
  lane: "efek" | "bingkai",
  doc: EditDoc,
  ctx: DocContext,
  leadPx: number,
  pxPerSec: number,
  locked: boolean,
  trimPending: boolean,
  dispatch: ((a: EditAction) => void) | undefined,
  onSelect: (sel: Selection) => void,
  onHoverJoin?: (idx: number | null) => void,
): void {
  onHoverJoin?.(null);
  if (locked || trimPending || !dispatch) return;
  const raw = e.dataTransfer?.getData(EFFECT_MIME);
  if (!raw) return;
  const payload = parseEffectDragPayload(raw);
  if (!payload) return;

  e.preventDefault();
  const rect = e.currentTarget.getBoundingClientRect();
  const safePxPerSec = Math.max(1, pxPerSec);
  const tDrop = Math.max(
    0,
    Math.min(ctx.duration, (e.clientX - rect.left - leadPx) / safePxPerSec),
  );

  if (payload.kind === "zoom") {
    if (lane !== "efek") return;
    const room = zoomAddability(doc, tDrop, ctx.duration);
    if (!room.ok) return;
    const id = nextOverlayId();
    dispatch({ type: "addZoom", t: tDrop, motion: payload.motion, id });
    onSelect({ kind: "effect", id });
    return;
  }

  const bestIdx = findNearestJoinInRadius(e, doc, ctx.duration, leadPx, pxPerSec);
  if (bestIdx === null) return;
  dispatch({
    type: "setTransition",
    index: bestIdx,
    transition: {
      type: payload.type,
      duration: TRANSITION_DEFAULT_DURATION[payload.type],
    },
  });
  onSelect({ kind: "transition", index: bestIdx });
}

export function efekTrackProps(
  lane: string,
  mode: "sederhana" | "lengkap",
  doc: EditDoc,
  ctx: DocContext,
  leadPx: number,
  pxPerSec: number,
  locked: boolean,
  trimPending: boolean,
  dispatch: ((a: EditAction) => void) | undefined,
  onSelect: (sel: Selection) => void,
  onHoverJoin?: (idx: number | null) => void,
): {
  role?: string;
  "aria-label"?: string;
  onDragOver?: (e: DragEvent<HTMLElement>) => void;
  onDragLeave?: () => void;
  onDrop?: (e: DragEvent<HTMLElement>) => void;
} {
  if (lane !== "efek" && !(lane === "bingkai" && mode === "lengkap")) {
    return {};
  }
  const targetLane = lane === "efek" ? "efek" : "bingkai";
  return {
    role: "group",
    "aria-label": targetLane === "efek" ? "Lajur Efek" : "Lajur Bingkai",
    onDragOver: (e) =>
      handleEfekTrackDragOver(
        e,
        targetLane,
        doc,
        ctx.duration,
        leadPx,
        pxPerSec,
        locked,
        trimPending,
        onHoverJoin,
      ),
    onDragLeave: () => {
      if (targetLane === "efek") onHoverJoin?.(null);
    },
    onDrop: (e) =>
      handleEfekTrackDrop(
        e,
        targetLane,
        doc,
        ctx,
        leadPx,
        pxPerSec,
        locked,
        trimPending,
        dispatch,
        onSelect,
        onHoverJoin,
      ),
  };
}
