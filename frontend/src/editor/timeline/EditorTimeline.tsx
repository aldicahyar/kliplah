import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipPiece } from "../../api/clips";
import { listImageAssets } from "../../api/system";
import { normalizeClipPieces, type TranscriptSentence } from "../../lib/clipPreview";
import { availableLayouts, LAYOUT_LABELS } from "../../lib/layoutEdit";
import { readPeople } from "../../lib/peopleSplit";
import { formatClock } from "../../lib/subtitleEdit";
import { SHAPE_LABELS, type ShapeKind } from "../shapes";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../doc";
import type { Selection } from "../selection";
import { audioTrackProps, useAudioLaneData } from "./audioTrack";
import { AudioTrackDecorations } from "./AudioTrackDecorations";
import { soundKeyOf } from "../audio/clipAudio";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { QuietPart } from "../audio/autoLevel";
import type { EditorAudioState } from "../audio/useEditorAudio";
import { canApplyAction, duplicateCommand, removeCommand, splitCommand } from "../timelineCommands";
import type { TrimResult } from "../useEditorDoc";
import { BlockMenu, type BlockMenuItem } from "./BlockMenu";
import { buildSourceBlocks } from "./sourceBlocks";
import { buildEfekBlocks, EffectTrackDecorations, efekTrackProps } from "./EffectLane";
import { KeyframeDiamonds } from "./KeyframeDiamonds";
import { useTimelineScroll } from "./useTimelineScroll";
import { ZoomMotionIcon, ZoomPanIcon } from "../effectIcons";
import type { ZoomMotion } from "../videoEffects";
import {
  clampZoom,
  fitPxPerSec,
  MAX_PX_PER_SEC,
  rulerTicks,
  type TimelineView,
} from "../timelineMath";
import {
  DRAG_THRESHOLD_PX,
  dragKindsFor,
  dragToAction,
  dragToPieces,
  hitZone,
  packRows,
  sentenceOutputTimes,
  snapPoints,
  sourceContext,
  isFixedBlock,
  type DragBlockKind,
  type DragTarget,
  type FixedBlockKind,
  type SourceContextResult,
} from "../timelineDrag";

export type LaneId = "teks" | "stiker" | "subtitel" | "efek" | "audio" | "bingkai" | "video" | "logo" | "sumber";
export type TimelineMode = "sederhana" | "lengkap";

export const TIMELINE_MODE_KEY = "kliplah:editor-timeline-mode";
export const TIMELINE_SNAP_KEY = "kliplah:editor-snap";

export function readTimelineMode(): TimelineMode {
  try {
    return localStorage.getItem(TIMELINE_MODE_KEY) === "sederhana"
      ? "sederhana"
      : "lengkap";
  } catch {
    return "lengkap";
  }
}

export function readTimelineSnap(): boolean {
  try {
    return localStorage.getItem(TIMELINE_SNAP_KEY) !== "0";
  } catch {
    return true;
  }
}

function piecesSame(a: ClipPiece[], b: ClipPiece[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].start !== b[i].start || a[i].end !== b[i].end || a[i].project_id !== b[i].project_id) {
      return false;
    }
  }
  return true;
}

function formatDeltaSec(delta: number): string {
  const sign = delta > 0.001 ? "+" : delta < -0.001 ? "-" : "";
  return `${sign}${Math.abs(delta).toFixed(1).replace(".", ",")} dtk`;
}

export interface EditorTimelineProps {
  doc: EditDoc;
  ctx: DocContext;
  view: TimelineView;
  onView: (next: TimelineView) => void;
  playerTime: number;
  playing?: boolean;
  seek: (t: number) => void;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  mode: TimelineMode;
  onMode: (mode: TimelineMode) => void;
  locked?: boolean;
  trimPending?: boolean;
  preview?: (action: EditAction) => void;
  commit?: () => void;
  cancel?: () => void;
  dispatch?: (action: EditAction) => void;
  trim?: (pieces: ClipPiece[]) => Promise<TrimResult>;
  sentences?: TranscriptSentence[];
  sourceDuration?: number | null;
  projectRanges?: number[][] | null | undefined;
  projectId?: string;
  snapEnabled?: boolean;
  onSnapEnabled?: (v: boolean) => void;
  imageAssetNames?: Record<string, string>;
  sounds?: SoundCatalog;
  editorAudio?: EditorAudioState;
  quiet?: readonly QuietPart[];
  sourceLabelText?: string;
}

function shortAssetLabel(raw: string | undefined, maxLen = 16): string {
  const trimmed = raw?.trim();
  if (!trimmed) return "Gambar";
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

interface TimelineBlock {
  lane: LaneId;
  kind: DragBlockKind | FixedBlockKind;
  id: string;
  index: number;
  start: number;
  end: number;
  label: string;
  accessibleName: string;
  selection: Selection;
  row?: number;
  auto?: boolean;
  hasAnimation?: boolean;
  motion?: ZoomMotion;
  hasPan?: boolean;
  personNames?: string;
  colorLabel?: "Filter sendiri" | "Tanpa filter";
}

const LANE_LABELS: Record<LaneId, string> = {
  teks: "Teks",
  stiker: "Stiker",
  subtitel: "Subtitel",
  efek: "Efek",
  audio: "Audio",
  bingkai: "Bingkai",
  video: "Video",
  logo: "Logo",
  sumber: "Sumber",
};

function isSelectionMatch(a: Selection, b: Selection): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "overlay" && b.kind === "overlay") return a.id === b.id;
  if (a.kind === "effect" && b.kind === "effect") return a.id === b.id;
  if (a.kind === "transition" && b.kind === "transition") return a.index === b.index;
  if (a.kind === "sfx" && b.kind === "sfx") return a.id === b.id;
  if (a.kind === "line" && b.kind === "line") return a.id === b.id;
  if (a.kind === "part" && b.kind === "part") return a.index === b.index;
  return true;
}

interface TimelineBlockItemProps {
  blk: TimelineBlock;
  left: number;
  width: number;
  row: number;
  selected: boolean;
  isDragging: boolean;
  canMove: boolean;
  canStart: boolean;
  canEnd: boolean;
  onPointerDown: (
    e: React.PointerEvent<HTMLButtonElement>,
    blk: TimelineBlock,
    kinds: { move: boolean; start: boolean; end: boolean },
  ) => void;
  onSelect: (sel: Selection) => void;
  onContextMenu: (e: React.MouseEvent<HTMLButtonElement>, blk: TimelineBlock) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>, blk: TimelineBlock) => void;
}

const TimelineBlockItem = memo(function TimelineBlockItem({
  blk,
  left,
  width,
  row,
  selected,
  isDragging,
  canMove,
  canStart,
  canEnd,
  onPointerDown,
  onSelect,
  onContextMenu,
  onKeyDown,
}: TimelineBlockItemProps) {
  const draggableAttr = canMove ? "move" : canStart || canEnd ? "edge" : undefined;
  const showHandles = width >= 18;
  return (
    <button
      type="button"
      className={`editor-timeline-block${selected ? " is-selected" : ""}${blk.auto ? " is-auto" : ""}${blk.kind === "music" ? " is-music" : ""}`}
      style={
        {
          left: `${left}px`,
          width: `${width}px`,
          "--row": row,
        } as React.CSSProperties
      }
      data-lane={blk.lane}
      data-kind={blk.kind}
      data-id={blk.id}
      data-row={row}
      data-draggable={draggableAttr}
      data-dragging={isDragging ? "true" : undefined}
      aria-label={blk.accessibleName}
      aria-pressed={selected}
      title={blk.personNames ? `${blk.label} · ${blk.personNames}` : undefined}
      onPointerDown={(e) => onPointerDown(e, blk, { move: canMove, start: canStart, end: canEnd })}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(blk.selection);
      }}
      onContextMenu={(e) => onContextMenu(e, blk)}
      onKeyDown={(e) => onKeyDown(e, blk)}
    >
      {canStart && showHandles ? (
        <span className="editor-timeline-handle is-start" data-zone="start" aria-hidden="true" />
      ) : null}
      <span className="editor-timeline-block-text" data-zone="body">
        {blk.motion ? <ZoomMotionIcon motion={blk.motion} size={11} /> : null}
        {blk.personNames && width >= 110 ? `${blk.label} · ${blk.personNames}` : blk.label}
        {blk.hasPan ? <ZoomPanIcon size={11} /> : null}
      </span>
      {blk.hasAnimation ? (
        <span
          className="editor-timeline-anim-dot"
          aria-label="Animasi sendiri"
          title="Animasi sendiri"
        />
      ) : null}
      {blk.colorLabel ? (
        <span
          className="editor-timeline-anim-dot"
          aria-label={blk.colorLabel}
          title={blk.colorLabel}
        />
      ) : null}
      {canEnd && showHandles ? (
        <span className="editor-timeline-handle is-end" data-zone="end" aria-hidden="true" />
      ) : null}
    </button>
  );
});

export const EditorTimeline = memo(function EditorTimeline({
  doc,
  ctx,
  view,
  onView,
  playerTime,
  playing = false,
  seek,
  selection,
  onSelect,
  mode,
  onMode,
  locked = false,
  trimPending = false,
  preview,
  commit,
  cancel,
  dispatch,
  trim,
  sentences = [],
  sourceDuration = null,
  projectRanges,
  projectId = "",
  snapEnabled = true,
  onSnapEnabled,
  imageAssetNames,
  sounds,
  editorAudio,
  quiet,
  sourceLabelText = "",
}: EditorTimelineProps) {
  const [fetchedAssetNames, setFetchedAssetNames] = useState<Record<string, string>>({});
  const [hoverJoinIndex, setHoverJoinIndex] = useState<number | null>(null);
  const hasAssetSticker = useMemo(
    () => doc.overlays.some((o) => o.type === "sticker" && o.source?.kind === "asset"),
    [doc.overlays],
  );
  useEffect(() => {
    if (imageAssetNames || !hasAssetSticker) return;
    const ctrl = new AbortController();
    listImageAssets(ctrl.signal, true)
      .then((assets) => {
        if (ctrl.signal.aborted) return;
        const map: Record<string, string> = {};
        for (const a of assets) {
          if (a.name) map[a.id] = a.name;
        }
        setFetchedAssetNames(map);
      })
      .catch(() => {
        // Offline/test fallback stays "Gambar"
      });
    return () => ctrl.abort();
  }, [imageAssetNames, hasAssetSticker]);
  const assetNameMap = imageAssetNames ?? fetchedAssetNames;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const headersInnerRef = useRef<HTMLDivElement>(null);
  const rulerDragRef = useRef(false);
  const playheadDragRef = useRef(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const snapEnabledRef = useRef(snapEnabled);
  snapEnabledRef.current = snapEnabled;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const latestDocRef = useRef(doc);
  latestDocRef.current = doc;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const playerTimeRef = useRef(playerTime);
  playerTimeRef.current = playerTime;
  const normalizedPiecesRef = useRef<ReturnType<typeof normalizeClipPieces>>([]);
  const sentencesRef = useRef(sentences);
  sentencesRef.current = sentences;
  const srcCtxRef = useRef<SourceContextResult | undefined>(undefined);
  const kbdCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [snapLineSec, setSnapLineSec] = useState<number | null>(null);
  const [trimGhost, setTrimGhost] = useState<{
    leftPx: number;
    widthPx: number;
    label: string;
  } | null>(null);
  const [menuState, setMenuState] = useState<{
    anchor: { x: number; y: number };
    blk: TimelineBlock;
    triggerEl: HTMLButtonElement;
  } | null>(null);

  const dragRef = useRef<{
    startX: number;
    startDoc: EditDoc;
    startCtx: DocContext;
    target: DragTarget;
    points: number[];
    moved: boolean;
    lastNoop: boolean;
    isTrim: boolean;
    trimKind?: "clipStart" | "clipEnd";
    srcCtx?: SourceContextResult;
    lastPieces?: ClipPiece[] | null;
    rafId: number | null;
    lastClientX: number;
    lastAltKey: boolean;
    cleanup: () => void;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (dragRef.current) {
        dragRef.current.cleanup();
        dragRef.current = null;
      }
      if (kbdCommitTimerRef.current !== null) {
        clearTimeout(kbdCommitTimerRef.current);
        kbdCommitTimerRef.current = null;
        commitRef.current?.();
      }
    };
  }, []);

  const duration = Math.max(0.1, ctx.duration);
  const minZoom = fitPxPerSec(duration, view.width);
  const normalizedPieces = useMemo(
    () => normalizeClipPieces(doc.pieces, projectId),
    [doc.pieces, projectId],
  );
  const srcCtx = useMemo(
    () => sourceContext(normalizedPieces, sourceDuration, projectRanges),
    [normalizedPieces, sourceDuration, projectRanges],
  );
  normalizedPiecesRef.current = normalizedPieces;
  srcCtxRef.current = srcCtx;
  const leadSec = mode === "lengkap" ? srcCtx.leadSec : 0;
  const leadSecRef = useRef(leadSec);
  leadSecRef.current = leadSec;
  const leadPx = leadSec * view.pxPerSec;
  const trailPx = mode === "lengkap" ? srcCtx.trailSec * view.pxPerSec : 0;
  const totalWidth = Math.max(view.width, leadPx + duration * view.pxPerSec + trailPx);
  const ticks = useMemo(() => rulerTicks(view, duration), [view, duration]);

  const prevPxPerSecRef = useRef(view.pxPerSec);
  const lastAnchorRef = useRef<{ firstStart: number; lastEnd: number; hasLead: boolean } | null>(
    null,
  );

  const setZoom = useCallback(
    (nextPxPerSec: number) => {
      const cur = viewRef.current;
      const clamped = clampZoom(nextPxPerSec, duration, cur.width);
      const el = scrollRef.current;
      const curScroll = el ? el.scrollLeft : cur.scrollLeft;
      const curLead = leadSecRef.current * cur.pxPerSec;
      const nextLead = leadSecRef.current * clamped;
      const leftTime = (curScroll - curLead) / Math.max(1, cur.pxPerSec);
      const nextScrollLeft = Math.max(0, Math.round(nextLead + leftTime * clamped));
      if (el) el.scrollLeft = nextScrollLeft;
      prevPxPerSecRef.current = clamped;
      onView({ ...cur, pxPerSec: clamped, scrollLeft: nextScrollLeft });
    },
    [duration, onView],
  );

  // Preserve left-edge time when zoom changes externally (e.g. Ctrl+= / Ctrl+-)
  useEffect(() => {
    const oldPx = prevPxPerSecRef.current;
    const newPx = view.pxPerSec;
    if (Math.abs(newPx - oldPx) < 1e-6) return;
    prevPxPerSecRef.current = newPx;
    const el = scrollRef.current;
    if (!el) return;
    const oldLead = leadSecRef.current * oldPx;
    const newLead = leadSecRef.current * newPx;
    const leftTime = (el.scrollLeft - oldLead) / Math.max(1, oldPx);
    const nextScroll = Math.max(0, Math.round(newLead + leftTime * newPx));
    el.scrollLeft = nextScroll;
  }, [view.pxPerSec]);

  // Measure timeline scroll container width and clamp zoom on resize (Penting 6)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateWidth = (rawWidth: number) => {
      const w = Math.round(rawWidth);
      if (w <= 0) return;
      const cur = viewRef.current;
      const clampedZoom = clampZoom(cur.pxPerSec, duration, w);
      if (w !== cur.width || clampedZoom !== cur.pxPerSec) {
        onView({ ...cur, width: w, pxPerSec: clampedZoom });
      }
    };

    if (el.clientWidth > 0) {
      updateWidth(el.clientWidth);
    }

    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [duration, onView]);

  // Position scroll so clip start (0s) is at the left edge only on initial load or trim bounds change
  const firstPieceStart = normalizedPieces[0]?.start ?? 0;
  const lastPieceEnd = normalizedPieces[normalizedPieces.length - 1]?.end ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    const hasLead = leadSec > 0;
    const prev = lastAnchorRef.current;
    const boundsChanged =
      prev === null ||
      Math.abs(prev.firstStart - firstPieceStart) > 1e-4 ||
      Math.abs(prev.lastEnd - lastPieceEnd) > 1e-4 ||
      (!prev.hasLead && hasLead);
    lastAnchorRef.current = { firstStart: firstPieceStart, lastEnd: lastPieceEnd, hasLead };
    if (!boundsChanged || !el || leadPx <= 0) return;
    el.scrollLeft = leadPx;
  }, [firstPieceStart, lastPieceEnd, leadSec, leadPx]);

  const visibleLanes: LaneId[] =
    mode === "sederhana"
      ? ["teks", "stiker", "subtitel", "efek", "audio"]
      : ["teks", "stiker", "subtitel", "efek", "audio", "bingkai", "video", "logo", "sumber"];

  const teksData = useMemo(() => {
    const blocks: TimelineBlock[] = [];
    const hookCfg = doc.style.hook as Record<string, unknown> | undefined;
    if (hookCfg?.enabled !== false && doc.hook_text.trim()) {
      const hookDur =
        hookCfg?.duration === "full"
          ? duration
          : typeof hookCfg?.duration === "number"
            ? Math.min(duration, Math.max(0.2, hookCfg.duration))
            : Math.min(duration, 3);
      blocks.push({
        lane: "teks",
        kind: "hook",
        id: "hook",
        index: 0,
        start: 0,
        end: hookDur,
        label: doc.hook_text,
        accessibleName: `Hook: ${doc.hook_text}, ${formatClock(0)} sampai ${formatClock(hookDur)}`,
        selection: { kind: "hook" },
      });
    }

    doc.overlays.forEach((o, index) => {
      if (o.type !== "label") return;
      const txt = o.text ?? "Label";
      blocks.push({
        lane: "teks",
        kind: "overlay",
        id: o.id,
        index,
        start: o.start,
        end: o.end,
        label: txt,
        accessibleName: `Label: ${txt}, ${formatClock(o.start)} sampai ${formatClock(o.end)}`,
        selection: { kind: "overlay", id: o.id },
      });
    });

    const rows = packRows(blocks);
    let maxRow = 0;
    for (let i = 0; i < blocks.length; i += 1) {
      blocks[i].row = rows[i];
      if (rows[i] > maxRow) maxRow = rows[i];
    }
    return { blocks, rowCount: blocks.length > 0 ? maxRow + 1 : 1 };
  }, [doc.style.hook, doc.hook_text, doc.overlays, duration]);

  const stikerData = useMemo(() => {
    const blocks: TimelineBlock[] = [];
    doc.overlays.forEach((o, index) => {
      if (o.type === "label") return;
      let txt = "Emoji";
      if (o.type === "shape") {
        const s = (o.style ?? {}) as Record<string, unknown>;
        const shape = typeof s.shape === "string" ? (s.shape as ShapeKind) : "rect";
        txt = SHAPE_LABELS[shape] ?? shape;
      } else if (o.type === "sticker") {
        txt =
          o.source?.kind === "asset"
            ? shortAssetLabel(assetNameMap[o.source.asset_id])
            : "Emoji";
      } else if (o.type === "arrow") {
        txt = "Panah lama";
      } else if (o.type === "emoji") {
        txt = "Emoji lama";
      }
      const anim = (o.style as Record<string, unknown> | undefined)?.animation as
        | { in?: string; out?: string }
        | null
        | undefined;
      const hasAnimation = Boolean(
        anim && ((anim.in && anim.in !== "none") || (anim.out && anim.out !== "none")),
      );
      blocks.push({
        lane: "stiker",
        kind: "overlay",
        id: o.id,
        index,
        start: o.start,
        end: o.end,
        label: txt,
        accessibleName: `${txt}, ${formatClock(o.start)} sampai ${formatClock(o.end)}`,
        selection: { kind: "overlay", id: o.id },
        hasAnimation,
      });
    });

    const rows = packRows(blocks);
    let maxRow = 0;
    for (let i = 0; i < blocks.length; i += 1) {
      blocks[i].row = rows[i];
      if (rows[i] > maxRow) maxRow = rows[i];
    }
    return { blocks, rowCount: blocks.length > 0 ? maxRow + 1 : 1 };
  }, [doc.overlays, assetNameMap]);

  const subtitelBlocks = useMemo<TimelineBlock[]>(
    () =>
      doc.subtitles.map((line, index) => ({
        lane: "subtitel",
        kind: "line",
        id: String(line.id),
        index,
        start: line.start,
        end: line.end,
        label: line.text,
        accessibleName: `Subtitel: ${line.text}, ${formatClock(line.start)} sampai ${formatClock(line.end)}${line.animation ? ", animasi sendiri" : ""}`,
        selection: { kind: "line", id: line.id },
        hasAnimation: Boolean(line.animation),
      })),
    [doc.subtitles],
  );

  const bingkaiBlocks = useMemo<TimelineBlock[]>(
    () =>
      doc.layout_segments.map((seg, index) => {
        const name = LAYOUT_LABELS[seg.layout] ?? seg.layout;
        const personNames =
          seg.layout === "people_split"
            ? readPeople(seg.params).map((p) => (p.name ?? "").trim()).filter(Boolean).join(", ")
            : (seg.person?.name ?? "").trim();
        const colorLabel =
          seg.color?.mode === "custom"
            ? "Filter sendiri"
            : seg.color?.mode === "none"
              ? "Tanpa filter"
              : undefined;
        return {
          lane: "bingkai",
          kind: "part",
          id: String(index),
          index,
          start: seg.start,
          end: seg.end,
          label: name,
          personNames: personNames || undefined,
          accessibleName: `Bingkai: ${name}${personNames ? `, ${personNames}` : ""}, ${formatClock(seg.start)} sampai ${formatClock(seg.end)}${colorLabel ? `, ${colorLabel}` : ""}`,
          selection: { kind: "part", index },
          colorLabel,
        };
      }),
    [doc.layout_segments],
  );

  const videoBlocks = useMemo<TimelineBlock[]>(() => {
    let acc = 0;
    return doc.pieces.map((piece, index) => {
      const span = Math.max(0, piece.end - piece.start);
      const start = acc;
      const end = acc + span;
      acc = end;
      return {
        lane: "video",
        kind: "piece",
        id: String(index),
        index,
        start,
        end,
        label: `Potongan ${index + 1}`,
        accessibleName: `Video: Potongan ${index + 1}, ${formatClock(start)} sampai ${formatClock(end)}`,
        selection: { kind: "video" },
      };
    });
  }, [doc.pieces]);

  const logoBlocks = useMemo<TimelineBlock[]>(() => {
    const rawLogo = doc.style.logo as Record<string, unknown> | null | undefined;
    if (rawLogo && typeof rawLogo === "object" && rawLogo.enabled !== false && rawLogo.asset_id) {
      return [
        {
          lane: "logo",
          kind: "logo",
          id: "logo",
          index: 0,
          start: 0,
          end: duration,
          label: "Logo",
          accessibleName: `Logo, ${formatClock(0)} sampai ${formatClock(duration)}`,
          selection: { kind: "logo" },
        },
      ];
    }
    return [];
  }, [doc.style.logo, duration]);

  const sourceBlocks = useMemo<TimelineBlock[]>(
    () =>
      buildSourceBlocks(
        { source_label_on: doc.source_label_on, style: doc.style }, ctx.projectStyle, sourceLabelText, duration,
      ),
    [doc.source_label_on, doc.style, ctx.projectStyle, sourceLabelText, duration],
  );

  const efekBlocks = useMemo<TimelineBlock[]>(
    () => buildEfekBlocks(doc.effects),
    [doc.effects],
  );

  const audioData = useAudioLaneData(doc.audio, duration, view.pxPerSec, draggingId, sounds, editorAudio);
  const audioRowCount = audioData.rowCount;

  const blocksByLane: Record<LaneId, TimelineBlock[]> = useMemo(
    () => ({
      teks: teksData.blocks,
      stiker: stikerData.blocks,
      subtitel: subtitelBlocks,
      efek: efekBlocks,
      audio: audioData.blocks,
      bingkai: bingkaiBlocks,
      video: videoBlocks,
      logo: logoBlocks,
      sumber: sourceBlocks,
    }),
    [teksData.blocks, stikerData.blocks, subtitelBlocks, efekBlocks, audioData.blocks, bingkaiBlocks, videoBlocks, logoBlocks, sourceBlocks],
  );
  const teksRowCount = teksData.rowCount;
  const stikerRowCount = stikerData.rowCount;
  const rowCounts: Record<LaneId, number> = {
    teks: teksRowCount, stiker: stikerRowCount, subtitel: 1, efek: 1, audio: audioRowCount, bingkai: 1, video: 1, logo: 1, sumber: 1,
  };
  const handleScroll = useTimelineScroll({
    scrollRef,
    headersInnerRef,
    viewRef,
    setZoom,
    onView,
    playing,
    playerTime,
    leadPx,
    layoutKey: `${mode}:${teksRowCount}:${stikerRowCount}:${audioRowCount}`,
  });

  const seekFromPointer = (clientX: number, target: HTMLElement) => {
    if (!Number.isFinite(clientX)) return;
    const rect = target.getBoundingClientRect();
    const x = clientX - rect.left - leadPx;
    const t = Math.max(0, Math.min(duration, x / Math.max(1, view.pxPerSec)));
    seek(t);
  };

  const handleModeChange = (nextMode: TimelineMode) => {
    try {
      localStorage.setItem(TIMELINE_MODE_KEY, nextMode);
    } catch {
      // ignore storage errors
    }
    onMode(nextMode);
  };

  const handleBlockContextMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, blk: TimelineBlock) => {
      e.preventDefault();
      e.stopPropagation();
      onSelect(blk.selection);
      if (blk.kind === "source") {
        setMenuState(null);
        return;
      }
      setMenuState({
        anchor: { x: e.clientX, y: e.clientY },
        blk,
        triggerEl: e.currentTarget,
      });
    },
    [onSelect],
  );

  const handleBlockPointerDown = useCallback(
    (
      e: React.PointerEvent<HTMLButtonElement>,
      blk: TimelineBlock,
      kinds: { move: boolean; start: boolean; end: boolean },
    ) => {
      if (locked || trimPending || e.button !== 0 || isFixedBlock(blk.kind)) return;
      if (kbdCommitTimerRef.current !== null) {
        clearTimeout(kbdCommitTimerRef.current);
        kbdCommitTimerRef.current = null;
        commitRef.current?.();
      }
      const curDoc = latestDocRef.current;
      const curCtx = ctxRef.current;
      const curSentences = sentencesRef.current;
      const curSrcCtx = srcCtxRef.current;

    const zoneEl = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-zone]");
    const explicitZone = zoneEl?.getAttribute("data-zone");
    let zone: "start" | "end" | "body";
    if (explicitZone === "start" || explicitZone === "end") {
      zone = explicitZone;
    } else {
      const rect = e.currentTarget.getBoundingClientRect();
      zone = hitZone(e.clientX - rect.left, rect.width);
    }

    const rawDragKind = zone === "body" ? "move" : zone;
    const dragKind = !kinds[rawDragKind] && kinds.move ? "move" : rawDragKind;
    if (!kinds[dragKind]) return;

    onSelect(blk.selection);

    const isTrim = blk.kind === "piece";
    const trimKind = isTrim ? (zone === "start" ? "clipStart" : "clipEnd") : undefined;
    const musicKey = curDoc.audio.music ? soundKeyOf("music", curDoc.audio.music.asset_id) : null;
    const songDuration =
      blk.kind === "music" && musicKey ? (sounds?.find(musicKey)?.duration ?? null) : undefined;
    const target: DragTarget = {
      lane: blk.lane,
      kind: isTrim ? (trimKind as "clipStart" | "clipEnd") : dragKind,
      blockKind: blk.kind,
      id: blk.id,
      ...(songDuration !== undefined ? { songDuration } : {}),
    };
    const sentTimes = isTrim ? [] : sentenceOutputTimes(curSentences, normalizedPiecesRef.current);
    const points = isTrim
      ? []
      : snapPoints(curDoc, curCtx, playerTimeRef.current, target, sentTimes, sourceLabelText);

    if (dragRef.current) {
      dragRef.current.cleanup();
      dragRef.current = null;
    }

    const runFrame = () => {
      const d = dragRef.current;
      if (!d) return;
      d.rafId = null;
      const pxPerSec = Math.max(1, viewRef.current.pxPerSec);
      const deltaSec = (d.lastClientX - d.startX) / pxPerSec;

      if (d.isTrim && d.trimKind && d.srcCtx) {
        const res = dragToPieces(d.trimKind, deltaSec, d.startDoc.pieces, d.srcCtx, sentencesRef.current, {
          pxPerSec,
          enabled: snapEnabledRef.current && !d.lastAltKey,
        });
        if (!res) return;
        d.lastPieces = res.pieces;
        const curLeadPx = mode === "lengkap" ? d.srcCtx.leadSec * pxPerSec : 0;
        const startDur = d.startCtx.duration;
        if (d.trimKind === "clipStart") {
          const actualDelta = res.pieces[0].start - d.startDoc.pieces[0].start;
          setTrimGhost({
            leftPx: curLeadPx + actualDelta * pxPerSec,
            widthPx: Math.max(12, (startDur - actualDelta) * pxPerSec),
            label: formatDeltaSec(actualDelta),
          });
          setSnapLineSec(
            res.snappedTo !== null ? res.snappedTo - d.startDoc.pieces[0].start : null,
          );
        } else {
          const lastIdx = res.pieces.length - 1;
          const actualDelta = res.pieces[lastIdx].end - d.startDoc.pieces[lastIdx].end;
          setTrimGhost({
            leftPx: curLeadPx,
            widthPx: Math.max(12, (startDur + actualDelta) * pxPerSec),
            label: formatDeltaSec(actualDelta),
          });
          setSnapLineSec(
            res.snappedTo !== null
              ? startDur + (res.snappedTo - d.startDoc.pieces[lastIdx].end)
              : null,
          );
        }
        return;
      }

      const res = dragToAction(d.target, deltaSec, d.startDoc, d.startCtx, {
        points: d.points,
        pxPerSec,
        enabled: snapEnabledRef.current && !d.lastAltKey,
      });
      if (!res) return;
      d.lastNoop = res.noop;
      preview?.(res.action);
      setSnapLineSec(res.snappedTo);
    };

    const onWinPointerMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      d.lastClientX = ev.clientX;
      d.lastAltKey = ev.altKey;
      if (!d.moved) {
        if (Math.abs(ev.clientX - d.startX) < DRAG_THRESHOLD_PX) return;
        d.moved = true;
        setDraggingId(`${d.target.blockKind}-${d.target.id}`);
      }
      if (d.rafId === null) {
        let syncRan = false;
        const id = requestAnimationFrame(() => {
          syncRan = true;
          runFrame();
        });
        if (!syncRan && dragRef.current === d) {
          d.rafId = id;
        }
      }
    };

    const finishDrag = (cancelled: boolean) => {
      const d = dragRef.current;
      if (!d) return;
      if (!cancelled && d.moved && d.rafId !== null) {
        cancelAnimationFrame(d.rafId);
        d.rafId = null;
        runFrame();
      } else if (d.rafId !== null) {
        cancelAnimationFrame(d.rafId);
        d.rafId = null;
      }
      dragRef.current = null;
      d.cleanup();
      setDraggingId(null);
      setSnapLineSec(null);
      setTrimGhost(null);
      if (!d.moved) return;
      if (d.isTrim) {
        if (!cancelled && d.lastPieces && !piecesSame(d.lastPieces, d.startDoc.pieces)) {
          void trim?.(d.lastPieces);
        }
        return;
      }
      if (cancelled || d.lastNoop) {
        cancel?.();
      } else {
        commit?.();
      }
    };

    const onWinPointerUp = () => finishDrag(false);
    const onWinPointerCancel = () => finishDrag(true);
    const onWinKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finishDrag(true);
      } else if (ev.key === "Alt") {
        ev.preventDefault();
      }
    };
    const onWinKeyUp = (ev: KeyboardEvent) => {
      if (ev.key === "Alt") {
        ev.preventDefault();
      }
    };

    const cleanup = () => {
      if (dragRef.current?.rafId !== null && dragRef.current?.rafId !== undefined) {
        cancelAnimationFrame(dragRef.current.rafId);
      }
      window.removeEventListener("pointermove", onWinPointerMove);
      window.removeEventListener("pointerup", onWinPointerUp);
      window.removeEventListener("pointercancel", onWinPointerCancel);
      window.removeEventListener("keydown", onWinKeyDown, true);
      window.removeEventListener("keyup", onWinKeyUp, true);
    };

    dragRef.current = {
      startX: e.clientX,
      startDoc: curDoc,
      startCtx: curCtx,
      target,
      points,
      moved: false,
      lastNoop: true,
      isTrim,
      trimKind,
      srcCtx: curSrcCtx,
      lastPieces: null,
      rafId: null,
      lastClientX: e.clientX,
      lastAltKey: e.altKey,
      cleanup,
    };

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic pointer events without an active pointer
    }
    window.addEventListener("pointermove", onWinPointerMove);
    window.addEventListener("pointerup", onWinPointerUp);
    window.addEventListener("pointercancel", onWinPointerCancel);
    window.addEventListener("keydown", onWinKeyDown, true);
    window.addEventListener("keyup", onWinKeyUp, true);
    },
    [locked, trimPending, mode, onSelect, preview, commit, cancel, trim, sourceLabelText],
  );

  const handleBlockKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, blk: TimelineBlock) => {
      if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        onSelect(blk.selection);
        if (blk.kind === "source") {
          setMenuState(null);
          return;
        }
        setMenuState({
          anchor: { x: Math.round(rect.left), y: Math.round(rect.bottom) },
          blk,
          triggerEl: e.currentTarget,
        });
        return;
      }
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        e.stopPropagation();
        if (locked || trimPending || isFixedBlock(blk.kind) || blk.kind === "piece") return;
        const curDoc = latestDocRef.current;
        const curCtx = ctxRef.current;
        const kinds = dragKindsFor(blk.kind, blk.index, curDoc, curCtx);
        const dragKind = e.shiftKey ? "end" : "move";
        if (!kinds[dragKind]) return;
        const step = e.key === "ArrowRight" ? 0.1 : -0.1;
        const target: DragTarget = {
          lane: blk.lane,
          kind: dragKind,
          blockKind: blk.kind,
          id: blk.id,
        };
        const res = dragToAction(target, step, curDoc, curCtx, {
          points: [],
          pxPerSec: 1,
          enabled: false,
        });
        if (res && !res.noop) {
          latestDocRef.current = reduceDoc(curDoc, res.action, curCtx);
          preview?.(res.action);
          if (kbdCommitTimerRef.current !== null) {
            clearTimeout(kbdCommitTimerRef.current);
          }
          kbdCommitTimerRef.current = setTimeout(() => {
            kbdCommitTimerRef.current = null;
            commitRef.current?.();
          }, 400);
        }
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const row = e.currentTarget.closest(".editor-timeline-track");
      if (!row) return;
      const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>("[data-kind]"));
      const idx = buttons.indexOf(e.currentTarget);
      if (idx === -1) return;
      const nextIdx = e.key === "ArrowRight" ? idx + 1 : idx - 1;
      if (nextIdx >= 0 && nextIdx < buttons.length) {
        e.preventDefault();
        e.stopPropagation();
        buttons[nextIdx].focus();
      }
    },
    [locked, trimPending, onSelect, preview],
  );

  const makeNewOverlayId = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const toolbarSplitAction = splitCommand(selection, doc, ctx, playerTime, makeNewOverlayId());

  const menuItems: BlockMenuItem[] = useMemo(() => {
    if (!menuState) return [];
    const { blk } = menuState;
    const items: BlockMenuItem[] = [];
    const newId = makeNewOverlayId();
    const splitAct = splitCommand(blk.selection, doc, ctx, playerTime, newId);
    items.push({
      id: "split",
      label: "Potong di playhead",
      disabled: locked || trimPending || !splitAct,
      onSelect: () => {
        if (splitAct) dispatch?.(splitAct);
      },
    });

    if (blk.kind === "overlay" || blk.kind === "effect" || blk.kind === "sfx") {
      const dupId = makeNewOverlayId();
      const dupAct = duplicateCommand(blk.selection, doc, ctx, dupId);
      items.push({
        id: "duplicate",
        label: blk.kind === "sfx" ? "Gandakan" : "Duplikat",
        disabled: locked || trimPending || !dupAct,
        onSelect: () => {
          if (dupAct) {
            dispatch?.(dupAct);
            onSelect({
              kind: blk.kind === "effect" ? "effect" : blk.kind === "sfx" ? "sfx" : "overlay",
              id: dupId,
            });
          }
        },
      });
    }

    if (blk.kind === "line") {
      const mergeAct: EditAction = { type: "mergeLine", id: Number(blk.id) };
      items.push({
        id: "merge",
        label: "Gabung dengan berikutnya",
        disabled: locked || trimPending || !canApplyAction(doc, mergeAct, ctx),
        onSelect: () => dispatch?.(mergeAct),
      });
    }

    if (blk.kind === "part") {
      const idx = blk.index;
      const mergeAct: EditAction = { type: "mergePart", index: idx };
      items.push({
        id: "merge",
        label: "Gabung dengan berikutnya",
        disabled: locked || trimPending || !canApplyAction(doc, mergeAct, ctx),
        onSelect: () => dispatch?.(mergeAct),
      });
      const seg = doc.layout_segments[idx];
      const layouts = availableLayouts(ctx.hasFacecam);
      items.push({
        id: "layout",
        label: "Ganti tata letak",
        disabled: locked || trimPending || !seg || seg.layout === "stack",
        children: layouts.map((layout) => {
          const act: EditAction = { type: "setPartLayout", index: idx, layout };
          return {
            id: `layout-${layout}`,
            label: LAYOUT_LABELS[layout],
            disabled: locked || trimPending || !seg || seg.layout === layout || !canApplyAction(doc, act, ctx),
            onSelect: () => dispatch?.(act),
          };
        }),
      });
    }

    const removeAct = removeCommand(blk.selection);
    if (removeAct) {
      items.push({
        id: "delete",
        label: "Hapus",
        disabled: locked || trimPending,
        onSelect: () => {
          dispatch?.(removeAct);
          onSelect(null);
        },
      });
    }

    return items;
  }, [menuState, doc, ctx, playerTime, locked, trimPending, dispatch, onSelect]);

  return (
    <div className="editor-timeline-inner">
      <div className="editor-timeline-toolbar">
        <div className="editor-timeline-mode">
          <button
            type="button"
            className={`editor-btn${mode === "sederhana" ? " is-active" : ""}`}
            aria-pressed={mode === "sederhana"}
            onClick={() => handleModeChange("sederhana")}
          >
            Sederhana
          </button>
          <button
            type="button"
            className={`editor-btn${mode === "lengkap" ? " is-active" : ""}`}
            aria-pressed={mode === "lengkap"}
            onClick={() => handleModeChange("lengkap")}
          >
            Lengkap
          </button>
        </div>

        <div className="editor-timeline-actions">
          <button
            type="button"
            className="editor-btn"
            disabled={locked || trimPending || !toolbarSplitAction}
            onClick={() => {
              if (!locked && !trimPending && toolbarSplitAction) {
                dispatch?.(toolbarSplitAction);
              }
            }}
          >
            Potong (S)
          </button>
          <button
            type="button"
            className={`editor-btn${snapEnabled ? " is-active" : ""}`}
            aria-pressed={snapEnabled}
            disabled={locked || trimPending}
            onClick={() => onSnapEnabled?.(!snapEnabled)}
          >
            Magnet (N)
          </button>
        </div>

        <div className="editor-timeline-zoom">
          <button
            type="button"
            className="editor-btn"
            aria-label="Perkecil zoom"
            onClick={() => setZoom(view.pxPerSec * 0.8)}
          >
            -
          </button>
          <input
            type="range"
            aria-label="Zoom lajur waktu"
            min={minZoom}
            max={MAX_PX_PER_SEC}
            step={1}
            value={view.pxPerSec}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
          <button
            type="button"
            className="editor-btn"
            aria-label="Perbesar zoom"
            onClick={() => setZoom(view.pxPerSec * 1.25)}
          >
            +
          </button>
        </div>
      </div>

      <div className="editor-timeline-body">
        <div className="editor-timeline-headers" aria-hidden="true">
          <div ref={headersInnerRef} className="editor-timeline-headers-inner">
            <div className="editor-timeline-ruler-spacer" />
            {visibleLanes.map((lane) => (
              <div
                key={lane}
                className="editor-timeline-lane-label"
                style={{
                  "--rows": rowCounts[lane],
                } as React.CSSProperties}
              >
                {LANE_LABELS[lane]}
              </div>
            ))}
          </div>
        </div>

        <div
          ref={scrollRef}
          className="editor-timeline-scroll"
          onScroll={(e) => handleScroll(e.currentTarget)}
        >
          <div
            className="editor-timeline-canvas"
            style={{ width: `${totalWidth}px` }}
          >
            <div
              ref={rulerRef}
              className="editor-timeline-ruler"
              onPointerDown={(e) => {
                rulerDragRef.current = true;
                try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic pointer events without an active pointer
    }
                seekFromPointer(e.clientX, e.currentTarget);
              }}
              onPointerMove={(e) => {
                if (!rulerDragRef.current) return;
                seekFromPointer(e.clientX, e.currentTarget);
              }}
              onPointerUp={() => {
                rulerDragRef.current = false;
              }}
              onPointerCancel={() => {
                rulerDragRef.current = false;
              }}
            >
              {ticks.map((tick) => (
                <div
                  key={tick.t}
                  className={`editor-timeline-tick${tick.major ? " is-major" : ""}`}
                  style={{ left: `${leadPx + tick.t * view.pxPerSec}px` }}
                >
                  {tick.major ? (
                    <span className="editor-timeline-tick-label tabular">{tick.label}</span>
                  ) : null}
                </div>
              ))}
            </div>

            <div
              className="editor-timeline-lanes"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  onSelect(null);
                }
              }}
            >
              {visibleLanes.map((lane) => {
                const blocks = blocksByLane[lane];
                return (
                  <div
                    key={lane}
                    className={`editor-timeline-track${lane === "video" && trimPending ? " is-trimming" : ""}`}
                    data-lane={lane}
                    data-trim-pending={lane === "video" && trimPending ? "true" : undefined}
                    style={{
                      "--rows": rowCounts[lane],
                    } as React.CSSProperties}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) {
                        onSelect(null);
                      }
                    }}
                    {...efekTrackProps(lane, mode, doc, ctx, leadPx, view.pxPerSec, locked, trimPending, dispatch, onSelect, setHoverJoinIndex)}
                    {...audioTrackProps(lane, doc, ctx, leadPx, view.pxPerSec, locked, trimPending, dispatch, onSelect)}
                  >
                    {lane === "audio" ? (
                      <AudioTrackDecorations
                        audio={doc.audio}
                        blocks={audioData.blocks}
                        clipDuration={duration}
                        leadPx={leadPx}
                        pxPerSec={view.pxPerSec}
                        sounds={sounds}
                        editorAudio={editorAudio}
                        quiet={quiet}
                      />
                    ) : null}
                    <EffectTrackDecorations
                      lane={lane}
                      mode={mode}
                      doc={doc}
                      leadPx={leadPx}
                      pxPerSec={view.pxPerSec}
                      selection={selection}
                      hoverJoinIndex={hoverJoinIndex}
                      locked={locked}
                      trimPending={trimPending}
                      onSelect={onSelect}
                      dispatch={dispatch}
                    />
                    {lane === "stiker" ? (
                      <KeyframeDiamonds
                        doc={doc}
                        blocks={stikerData.blocks}
                        leadPx={leadPx}
                        pxPerSec={view.pxPerSec}
                        playerTime={playerTime}
                        snapEnabled={snapEnabled}
                        locked={locked}
                        trimPending={trimPending}
                        onSelect={onSelect}
                        seek={seek}
                        dispatch={dispatch}
                        preview={preview}
                        commit={commit}
                        cancel={cancel}
                      />
                    ) : null}
                    {lane === "video" && mode === "lengkap" && srcCtx.leadSec > 0 ? (
                      <div
                        className="editor-timeline-source-area is-lead"
                        style={{ left: "0px", width: `${leadPx}px` }}
                        aria-hidden="true"
                      />
                    ) : null}
                    {lane === "video" && mode === "lengkap" && srcCtx.trailSec > 0 ? (
                      <div
                        className="editor-timeline-source-area is-trail"
                        style={{
                          left: `${leadPx + duration * view.pxPerSec}px`,
                          width: `${trailPx}px`,
                        }}
                        aria-hidden="true"
                      />
                    ) : null}
                    {blocks.map((blk) => {
                      const left = leadPx + blk.start * view.pxPerSec;
                      const width = Math.max(12, (blk.end - blk.start) * view.pxPerSec);
                      const selected = isSelectionMatch(selection, blk.selection);
                      const row = blk.row ?? 0;
                      const kinds = dragKindsFor(blk.kind, blk.index, doc, ctx);
                      const isDragging = draggingId === `${blk.kind}-${blk.id}`;
                      return (
                        <TimelineBlockItem
                          key={`${blk.kind}-${blk.id}`}
                          blk={blk}
                          left={left}
                          width={width}
                          row={row}
                          selected={selected}
                          isDragging={isDragging}
                          canMove={kinds.move}
                          canStart={kinds.start}
                          canEnd={kinds.end}
                          onPointerDown={handleBlockPointerDown}
                          onSelect={onSelect}
                          onContextMenu={handleBlockContextMenu}
                          onKeyDown={handleBlockKeyDown}
                        />
                      );
                    })}

                    {lane === "video"
                      ? ctx.boundaries.map((b) => (
                          <div
                            key={`seam-${b}`}
                            className="editor-timeline-seam"
                            style={{ left: `${leadPx + b * view.pxPerSec}px` }}
                            aria-hidden="true"
                          />
                        ))
                      : null}
                    {lane === "video" && trimGhost ? (
                      <div
                        className="editor-timeline-trim-ghost tabular"
                        style={{ left: `${trimGhost.leftPx}px`, width: `${trimGhost.widthPx}px` }}
                        aria-hidden="true"
                      >
                        {trimGhost.label}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {snapLineSec !== null ? (
                <div
                  className="editor-timeline-snapline"
                  style={{ left: `${leadPx + snapLineSec * view.pxPerSec}px` }}
                  aria-hidden="true"
                />
              ) : null}

              <div
                className="editor-timeline-playhead"
                style={{ left: `${leadPx + playerTime * view.pxPerSec}px` }}
                aria-hidden="true"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  playheadDragRef.current = true;
                  try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic pointer events without an active pointer
    }
                  if (rulerRef.current) {
                    seekFromPointer(e.clientX, rulerRef.current);
                  }
                }}
                onPointerMove={(e) => {
                  if (!playheadDragRef.current || !rulerRef.current) return;
                  seekFromPointer(e.clientX, rulerRef.current);
                }}
                onPointerUp={() => {
                  playheadDragRef.current = false;
                }}
                onPointerCancel={() => {
                  playheadDragRef.current = false;
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {menuState ? (
        <BlockMenu
          anchor={menuState.anchor}
          items={menuItems}
          onClose={() => {
            const trigger = menuState.triggerEl;
            setMenuState(null);
            trigger?.focus();
          }}
        />
      ) : null}
    </div>
  );
});
