import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { FontOption } from "../../api/system";
import {
  activeLayoutAt,
  activeSubtitleAt,
  activeSubtitleLineAt,
  assLineHeightCqh,
  assSizeToCqh,
  buildHookTextShadow,
  cropObjectPositionPct,
  hookVisibleAt,
  previewStyleFromEffective,
  SUBTITLE_MARGIN_PCT,
  type PreviewAnchor,
  type PreviewBoxStyle,
} from "../../lib/clipPreview";
import { ensureFontLoaded } from "../../lib/fontLoader";
import { LAYOUT_PARAM_RANGES } from "../../lib/layoutEdit";
import {
  MAX_SHAPES,
  MAX_STICKERS,
  countShapes,
  countStickers,
  emojiFileUrl,
  type Overlay,
  type StickerSource,
} from "../../lib/overlayEdit";
import { SHAPE_KINDS, type ShapeKind } from "../shapes";
import { activeLineId, formatClock } from "../../lib/subtitleEdit";
import type { UseClipPlaybackResult } from "../../lib/useClipPlayback";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { colorMatrix, readClipFilter, resolveFilter } from "../colorFilter";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import { TEXT_PRESETS } from "../textPresets";
import { computeStageVideoFx, ZoomCenterOverlay } from "./ZoomCenterOverlay";
import {
  CANVAS_H,
  faceCropPanX,
  guideSnap,
  hitStack,
  nearestLogoAnchor,
  nextInStack,
  resizeBox,
  resizeSize,
  rotationFromPointer,
  screenToCanvas,
  verticalPosition,
  type DOMRectLike,
  type Guide,
  type ResizeEdge,
  type StageElementKind,
} from "../stageGeometry";
import {
  IconPause,
  IconPlay,
  IconStepBack,
  IconStepForward,
  IconToStart,
} from "../icons";
import { RenderPreviewLayer } from "./RenderPreviewLayer";
import { useRenderPreview } from "./useRenderPreview";
import { AnimatedCaption, animStyle, inOutAnimState } from "./AnimatedCaption";
import { LegacyArrow, StageShape } from "./StageShape";
import { StageSticker } from "./StageSticker";
import { StickerMotionPath } from "./StickerMotionPath";
import {
  buildStickerKfArrowAction,
  buildStickerKfDragAction,
  buildStickerKfResizeAction,
  captureStickerKeyframeTarget,
} from "./useStickerKeyframeDrag";

type ValidStickerDropPayload =
  | { kind: "shape"; shape: ShapeKind }
  | { kind: "sticker"; source: StickerSource; size?: number };

function parseStickerDropPayload(raw: string): ValidStickerDropPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.kind === "shape") {
    if (typeof obj.shape !== "string" || !SHAPE_KINDS.includes(obj.shape as ShapeKind)) {
      return null;
    }
    return { kind: "shape", shape: obj.shape as ShapeKind };
  }
  if (obj.kind === "sticker") {
    const rawSrc = obj.source;
    if (!rawSrc || typeof rawSrc !== "object" || Array.isArray(rawSrc)) return null;
    const srcObj = rawSrc as Record<string, unknown>;
    let source: StickerSource;
    if (srcObj.kind === "emoji") {
      const emoji = typeof srcObj.emoji === "string" ? srcObj.emoji.trim() : "";
      if (!emoji) return null;
      source = { kind: "emoji", emoji };
    } else if (srcObj.kind === "asset") {
      const assetId = typeof srcObj.asset_id === "string" ? srcObj.asset_id.trim() : "";
      const aspect = srcObj.aspect;
      if (!assetId || typeof aspect !== "number" || !Number.isFinite(aspect) || aspect <= 0) {
        return null;
      }
      source = { kind: "asset", asset_id: assetId, aspect };
    } else {
      return null;
    }
    const size =
      typeof obj.size === "number" && Number.isFinite(obj.size) && obj.size > 0
        ? Math.min(1080, Math.max(24, Math.round(obj.size)))
        : undefined;
    return { kind: "sticker", source, size };
  }
  return null;
}

export const SAFE_AREA = {
  topPct: 8,
  bottomPct: 20,
  rightPct: 12,
} as const;

export interface EditorStageProps {
  clipId?: string;
  docRevision?: number;
  flushNow?: () => Promise<boolean>;
  doc: EditDoc;
  ctx: DocContext;
  playback: UseClipPlaybackResult;
  fontUrl?: string;
  fonts?: ReadonlyArray<FontOption>;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  safeArea: boolean;
  onToggleSafeArea: () => void;
  dispatch?: (action: EditAction) => void;
  preview?: (action: EditAction) => void;
  commit?: () => void;
  cancel?: () => void;
  locked?: boolean;
  trimPending?: boolean;
  showOriginal?: boolean;
  projectStyle?: Record<string, unknown>;
}

const DRAG_THRESHOLD_PX = 3;
const KBD_DEBOUNCE_MS = 400;
const LABEL_DEFAULT_SIZE = 56;
const ARROW_OR_EMOJI_DEFAULT_SIZE = 160;
const LABEL_DEFAULT_COLOR = "#FFFFFF";
const LABEL_DEFAULT_BOX_COLOR = "#000000";
const LABEL_DEFAULT_BOX_OPACITY = 0.6;
const LABEL_DEFAULT_BOX_PADDING = 16;
const LOGO_MARGIN_PX = 48;
const FACECAM_LAYOUT_SET = new Set(["facecam_gameplay", "gameplay_full", "facecam_full"]);
const CORNERS = ["nw", "ne", "sw", "se"] as const;
const BOX_EDGES: readonly ResizeEdge[] = ["nw", "ne", "sw", "se", "n", "e", "s", "w"];
const LINE_EDGES: readonly ResizeEdge[] = ["w", "e"];

function sortOverlaysForStage(overlays: ReadonlyArray<Overlay>): Overlay[] {
  const rank = (type: Overlay["type"]): number => {
    if (type === "emoji") return 0;
    if (type === "sticker") return 1;
    if (type === "shape") return 2;
    return 3; // arrow & label
  };
  return overlays
    .map((ov, idx) => ({ ov, idx, r: rank(ov.type) }))
    .sort((a, b) => {
      if (a.r !== b.r) return a.r - b.r;
      if (a.r === 1 || a.r === 2) {
        if (a.ov.start !== b.ov.start) return a.ov.start - b.ov.start;
      }
      return a.idx - b.idx;
    })
    .map((item) => item.ov);
}

function clamp01(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
}

function logoAnchorStyle(anchor: string): Record<string, string> {
  const mx = `${((LOGO_MARGIN_PX / 1080) * 100).toFixed(3)}%`;
  const my = `${((LOGO_MARGIN_PX / 1920) * 100).toFixed(3)}%`;
  switch (anchor) {
    case "top-left":
      return { top: my, left: mx };
    case "top-center":
      return { top: my, left: "50%", transform: "translateX(-50%)" };
    case "bottom-left":
      return { bottom: my, left: mx };
    case "bottom-right":
      return { bottom: my, right: mx };
    case "top-right":
    default:
      return { top: my, right: mx };
  }
}

function anchorPositionStyle(anchor: PreviewAnchor, offsetPct: number): Record<string, string> {
  if (anchor === "top") return { top: `${offsetPct}%`, bottom: "auto" };
  if (anchor === "center") {
    return {
      top: `calc(50% + ${offsetPct.toFixed(3)}%)`,
      bottom: "auto",
      transform: "translateY(-50%)",
    };
  }
  return { bottom: `${offsetPct}%`, top: "auto" };
}

function boxOverlayStyle(box: PreviewBoxStyle): Record<string, string> {
  const hex = box.color.replace("#", "");
  const r = Number.parseInt(hex.slice(0, 2), 16) || 0;
  const g = Number.parseInt(hex.slice(2, 4), 16) || 0;
  const b = Number.parseInt(hex.slice(4, 6), 16) || 0;
  return {
    backgroundColor: `rgba(${r}, ${g}, ${b}, ${box.opacity})`,
    padding: `${Math.max(2, Math.round(box.padding * 0.35))}px ${Math.max(4, Math.round(box.padding * 0.6))}px`,
  };
}

function selectionFromStageKey(key: string): Selection {
  if (key === "hook") return { kind: "hook" };
  if (key === "logo") return { kind: "logo" };
  if (key.startsWith("subtitle:")) {
    const id = Number(key.slice("subtitle:".length));
    return Number.isFinite(id) ? { kind: "line", id } : null;
  }
  if (key.startsWith("overlay:")) {
    return { kind: "overlay", id: key.slice("overlay:".length) };
  }
  return null;
}

function StageHandles({
  withRotate,
  handleMode = "corners",
  onHandlePointerDown,
}: {
  withRotate?: boolean;
  handleMode?: "corners" | "box" | "line";
  onHandlePointerDown: (
    e: React.PointerEvent<HTMLSpanElement>,
    mode: "resize" | "rotate",
    edge?: ResizeEdge,
  ) => void;
}) {
  const edges: readonly ResizeEdge[] =
    handleMode === "line" ? LINE_EDGES : handleMode === "box" ? BOX_EDGES : CORNERS;
  return (
    <>
      {edges.map((c) => (
        <span
          key={c}
          className="editor-stage-handle"
          data-handle="resize"
          data-corner={c}
          aria-hidden="true"
          onPointerDown={(e) => onHandlePointerDown(e, "resize", c)}
        />
      ))}
      {withRotate ? (
        <span
          className="editor-stage-handle-rotate"
          data-handle="rotate"
          aria-hidden="true"
          onPointerDown={(e) => onHandlePointerDown(e, "rotate")}
        />
      ) : null}
    </>
  );
}

export function EditorStage({
  clipId = "",
  docRevision = 0,
  flushNow,
  doc,
  ctx,
  playback,
  fontUrl,
  fonts,
  selection,
  onSelect,
  safeArea,
  onToggleSafeArea,
  dispatch,
  preview,
  commit,
  cancel,
  locked = false,
  trimPending = false,
  showOriginal = false,
  projectStyle,
}: EditorStageProps) {
  const {
    videoRef,
    blurCanvasRef,
    activeSegment,
    outTime,
    duration,
    playing,
    videoAspect,
    mediaError,
    play: _play,
    videoProps,
  } = playback;
  void _play;

  const canvasRef = useRef<HTMLDivElement>(null);
  const inlineRef = useRef<HTMLTextAreaElement>(null);
  const [activeGuides, setActiveGuides] = useState<Guide[]>([]);
  const [editing, setEditing] = useState<
    | { kind: "label"; id: string; original: string }
    | { kind: "hook"; original: string }
    | { kind: "subtitle"; id: number; original: string }
    | null
  >(null);
  const [editDraft, setEditDraft] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [draggingZoomCenter, setDraggingZoomCenter] = useState(false);
  const fxVisual = useMemo(
    () => computeStageVideoFx(outTime, doc.effects, doc.layout_segments, draggingZoomCenter),
    [outTime, doc.effects, doc.layout_segments, draggingZoomCenter],
  );
  const selectedZoom =
    selection?.kind === "effect" ? (doc.effects.find((e) => e.id === selection.id) ?? null) : null;
  const selectedSticker =
    selection?.kind === "overlay"
      ? (doc.overlays.find((o) => o.id === selection.id && o.type === "sticker") ?? null)
      : null;
  const outTimeRef = useRef(outTime);
  outTimeRef.current = outTime;
  const editingRef = useRef(editing);
  editingRef.current = editing;

  const noopFlush = useCallback(async () => true, []);
  const renderPreview = useRenderPreview({
    clipId,
    docRevision,
    locked,
    flushNow: flushNow ?? noopFlush,
    outTime,
    playing,
    blocked: editing !== null || dragging || trimPending,
  });
  const previewVisible = renderPreview.view.visible;

  useEffect(() => {
    if (editing && inlineRef.current) {
      inlineRef.current.focus();
      inlineRef.current.select();
    }
  }, [editing]);

  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const docRef = useRef(doc);
  docRef.current = doc;
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  const safeAreaRef = useRef(safeArea);
  safeAreaRef.current = safeArea;

  const lastClickRef = useRef<{ x: number; y: number; key: string } | null>(null);
  const kbdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const kbdOverlayCacheRef = useRef<Record<string, { x: number; y: number }>>({});
  const kbdVertCacheRef = useRef<Record<string, { anchor: "top" | "middle" | "bottom"; offset_y: number }>>({});

  const flushKbdCommit = useCallback(() => {
    if (kbdTimerRef.current !== null) {
      clearTimeout(kbdTimerRef.current);
      kbdTimerRef.current = null;
      kbdOverlayCacheRef.current = {};
      kbdVertCacheRef.current = {};
      commitRef.current?.();
    }
  }, []);

  const scheduleKbdCommit = useCallback(() => {
    if (kbdTimerRef.current !== null) clearTimeout(kbdTimerRef.current);
    kbdTimerRef.current = setTimeout(() => {
      kbdTimerRef.current = null;
      kbdOverlayCacheRef.current = {};
      kbdVertCacheRef.current = {};
      commitRef.current?.();
    }, KBD_DEBOUNCE_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (kbdTimerRef.current !== null) {
        clearTimeout(kbdTimerRef.current);
        kbdTimerRef.current = null;
        commitRef.current?.();
      }
    };
  }, []);

  const dragRef = useRef<{
    cleanup: () => void;
    rafId: number | null;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (dragRef.current) {
        if (dragRef.current.rafId !== null) {
          cancelAnimationFrame(dragRef.current.rafId);
          dragRef.current.rafId = null;
        }
        const wasMoved = dragRef.current.moved;
        dragRef.current.cleanup();
        dragRef.current = null;
        if (wasMoved) {
          cancelRef.current?.();
        }
      }
    };
  }, []);

  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (mq.media !== "(prefers-reduced-motion: reduce)") return;
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const effPreview = useMemo(() => previewStyleFromEffective(doc.style, fonts), [doc.style, fonts]);

  useEffect(() => {
    if (effPreview.fontFamily && fontUrl) {
      void ensureFontLoaded(effPreview.fontFamily, fontUrl);
    }
  }, [effPreview.fontFamily, fontUrl]);

  const activeLayout = activeLayoutAt(doc.layout_segments, outTime);
  const activePartIndex = activeLayout
    ? doc.layout_segments.findIndex((s) => s === activeLayout)
    : -1;
  const activeSegmentColor =
    activePartIndex >= 0 ? doc.layout_segments[activePartIndex]?.color : undefined;
  const clipColorFilter = useMemo(() => readClipFilter(doc.style, projectStyle), [doc.style, projectStyle]);
  const effectiveColorFilter = useMemo(
    () => (showOriginal ? null : resolveFilter(activeSegmentColor, clipColorFilter)),
    [showOriginal, activeSegmentColor, clipColorFilter],
  );
  const rawFilterId = useId();
  const svgFilterId = `editor-color-${rawFilterId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const matrixValues = useMemo(
    () => (effectiveColorFilter ? colorMatrix(effectiveColorFilter).join(" ") : null),
    [effectiveColorFilter],
  );
  const svgFilterUrl = matrixValues ? `url(#${svgFilterId})` : null;
  const layoutName = activeLayout?.layout ?? "fit_blur";
  const isCrop = layoutName === "face_crop";
  const isFitLayout = layoutName === "fit_blur" || layoutName === "fit_solid";
  const isFacecamLayout = FACECAM_LAYOUT_SET.has(layoutName);

  const fitY =
    isFitLayout && typeof activeLayout?.params?.y === "number"
      ? (activeLayout.params.y as number)
      : layoutName === "fit_solid"
        ? -0.15
        : 0;
  const fitScale =
    isFitLayout && typeof activeLayout?.params?.scale === "number"
      ? (activeLayout.params.scale as number)
      : 1;
  const fitTransform =
    isFitLayout && (fitY !== 0 || fitScale !== 1)
      ? `translateY(${Math.round(fitY * 1000) / 10}%) scale(${fitScale})`
      : undefined;

  const bgRecord = doc.style.background as Record<string, unknown> | undefined;
  const solidColor =
    layoutName === "fit_solid"
      ? typeof activeLayout?.params?.color === "string"
        ? (activeLayout.params.color as string)
        : typeof bgRecord?.color === "string"
          ? bgRecord.color
          : undefined
      : undefined;

  const cropX = typeof activeLayout?.params?.x === "number" ? (activeLayout.params.x as number) : 0.5;
  const cropZoom =
    typeof activeLayout?.params?.zoom === "number" && (activeLayout.params.zoom as number) > 1
      ? (activeLayout.params.zoom as number)
      : 1;

  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelZoomCacheRef = useRef<number | null>(null);
  const flushWheelCommit = useCallback(() => {
    if (wheelTimerRef.current !== null) {
      clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = null;
      wheelZoomCacheRef.current = null;
      commitRef.current?.();
    }
  }, []);
  const wheelCtxRef = useRef({
    locked,
    trimPending,
    selection,
    activePartIndex,
    isCrop,
    isFitLayout,
    cropZoom,
    fitScale,
  });
  wheelCtxRef.current = {
    locked,
    trimPending,
    selection,
    activePartIndex,
    isCrop,
    isFitLayout,
    cropZoom,
    fitScale,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const st = wheelCtxRef.current;
      if (
        st.locked ||
        st.trimPending ||
        st.selection?.kind !== "part" ||
        st.selection.index !== st.activePartIndex ||
        (!st.isCrop && !st.isFitLayout)
      ) {
        return;
      }
      e.preventDefault();
      const key = st.isCrop ? "zoom" : "scale";
      const range = LAYOUT_PARAM_RANGES[st.isCrop ? "face_crop" : "fit_blur"][key];
      const cur = wheelZoomCacheRef.current ?? (st.isCrop ? st.cropZoom : st.fitScale);
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      const next = Math.round(Math.max(range.min, Math.min(range.max, cur + delta)) * 100) / 100;
      if (next === cur) return;
      wheelZoomCacheRef.current = next;
      previewRef.current?.({
        type: "setPartParam",
        index: st.activePartIndex,
        key,
        value: next,
      });
      if (wheelTimerRef.current !== null) clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = setTimeout(() => {
        wheelTimerRef.current = null;
        wheelZoomCacheRef.current = null;
        commitRef.current?.();
      }, KBD_DEBOUNCE_MS);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      if (wheelTimerRef.current !== null) {
        clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = null;
        wheelZoomCacheRef.current = null;
        commitRef.current?.();
      }
    };
  }, []);

  const activeSubLine = useMemo(
    () => (effPreview.subtitle.enabled ? activeSubtitleLineAt(doc.subtitles, outTime) : null),
    [effPreview.subtitle.enabled, doc.subtitles, outTime],
  );
  const currentLineId = useMemo(
    () => (effPreview.subtitle.enabled ? activeLineId(doc.subtitles, outTime) : null),
    [effPreview.subtitle.enabled, doc.subtitles, outTime],
  );
  const subtitleText = effPreview.subtitle.enabled
    ? (activeSubLine?.text ?? activeSubtitleAt(doc.subtitles, outTime))
    : null;

  const visibleOverlays = useMemo(
    () => sortOverlaysForStage(doc.overlays.filter((o) => outTime >= o.start && outTime <= o.end)),
    [doc.overlays, outTime],
  );

  const speakerEmojiEnabled =
    (doc.style.subtitle as Record<string, unknown> | undefined)?.speaker_emoji === true;

  const rawLogo = doc.style.logo as Record<string, unknown> | null | undefined;
  const logoObj =
    rawLogo &&
    typeof rawLogo === "object" &&
    rawLogo.enabled !== false &&
    (typeof rawLogo.url === "string" || typeof rawLogo.asset_id === "string")
      ? {
          url:
            typeof rawLogo.url === "string"
              ? rawLogo.url
              : `/api/assets/${String(rawLogo.asset_id)}`,
          anchor: typeof rawLogo.anchor === "string" ? rawLogo.anchor : "top-right",
          size: typeof rawLogo.size === "number" ? rawLogo.size : 160,
          opacity: typeof rawLogo.opacity === "number" ? rawLogo.opacity : 0.9,
        }
      : null;

  const getStageElementByKey = (key: string): HTMLElement | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(key) : key;
    return canvas.querySelector<HTMLElement>(`[data-stage-key="${escaped}"]`);
  };

  const collectStageRects = (): Array<{ key: string; rect: DOMRectLike }> => {
    const canvas = canvasRef.current;
    if (!canvas) return [];
    const curDoc = docRef.current;
    const keysTopToBottom: string[] = [];

    // Click priority: all active overlays (top visual layer first) before logo/subtitle/hook.
    const activeOvs = sortOverlaysForStage(
      curDoc.overlays.filter((o) => outTime >= o.start && outTime <= o.end),
    );
    for (let i = activeOvs.length - 1; i >= 0; i -= 1) {
      keysTopToBottom.push(`overlay:${activeOvs[i].id}`);
    }
    // 2. logo
    keysTopToBottom.push("logo");
    // 3. subtitle
    if (currentLineId !== null) keysTopToBottom.push(`subtitle:${currentLineId}`);
    // 4. hook
    keysTopToBottom.push("hook");

    const out: Array<{ key: string; rect: DOMRectLike }> = [];
    for (const key of keysTopToBottom) {
      const el = getStageElementByKey(key);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      out.push({ key, rect: r });
    }
    return out;
  };

  const startPointerSession = (
    pointerId: number,
    startClientX: number,
    startClientY: number,
    onFrame: (clientX: number, clientY: number, shiftKey: boolean) => boolean,
    onDone?: () => void,
  ) => {
    flushKbdCommit();
    flushWheelCommit();
    if (dragRef.current) {
      dragRef.current.cleanup();
      dragRef.current = null;
    }

    const canvas = canvasRef.current;
    try {
      canvas?.setPointerCapture?.(pointerId);
    } catch {
      // jsdom or detached element
    }

    let lastX = startClientX;
    let lastY = startClientY;
    let lastShift = false;
    let lastNoop = false;
    const session = {
      rafId: null as number | null,
      moved: false,
      cleanup: () => {},
    };

    const runFrame = () => {
      session.rafId = null;
      lastNoop = onFrame(lastX, lastY, lastShift);
    };

    const onMove = (ev: PointerEvent) => {
      lastX = ev.clientX;
      lastY = ev.clientY;
      lastShift = ev.shiftKey;
      if (!session.moved) {
        if (Math.hypot(lastX - startClientX, lastY - startClientY) < DRAG_THRESHOLD_PX) return;
        session.moved = true;
        setDragging(true);
      }
      if (session.rafId === null) {
        let syncRan = false;
        const id = requestAnimationFrame(() => {
          syncRan = true;
          runFrame();
        });
        if (!syncRan && dragRef.current === session) {
          session.rafId = id;
        }
      }
    };

    const finish = (cancelled: boolean) => {
      if (dragRef.current !== session) return;
      if (!cancelled && session.moved && session.rafId !== null) {
        cancelAnimationFrame(session.rafId);
        session.rafId = null;
        runFrame();
      } else if (session.rafId !== null) {
        cancelAnimationFrame(session.rafId);
        session.rafId = null;
      }
      session.cleanup();
      dragRef.current = null;
      setDragging(false);
      setActiveGuides([]);
      onDone?.();

      if (cancelled) {
        cancelRef.current?.();
      } else if (session.moved) {
        if (lastNoop) {
          cancelRef.current?.();
        } else {
          commitRef.current?.();
        }
      }
    };

    const onUp = () => finish(false);
    const onCancel = () => finish(true);
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onEsc, { capture: true });

    session.cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onEsc, { capture: true });
      try {
        canvas?.releasePointerCapture?.(pointerId);
      } catch {
        // ignore
      }
    };

    dragRef.current = session;
  };

  const handleHandlePointerDown = (
    e: React.PointerEvent<HTMLSpanElement>,
    mode: "resize" | "rotate",
    stageKey: string,
    edge?: ResizeEdge,
  ) => {
    if (e.button !== 0 || locked || trimPending) return;
    e.stopPropagation();
    const el = getStageElementByKey(stageKey);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const curDoc = docRef.current;

    if (mode === "rotate" && stageKey.startsWith("overlay:")) {
      const id = stageKey.slice("overlay:".length);
      const ov = curDoc.overlays.find((o) => o.id === id);
      if (!ov) return;
      const startRot = ov.rotation;
      const isLegacyEmoji = ov.type === "emoji";
      const startAngle = Math.atan2(e.clientY - cy, e.clientX - cx);
      startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py, shiftKey) => {
        const nextRaw = rotationFromPointer(
          cx,
          cy,
          px,
          py,
          isLegacyEmoji ? -startRot : startRot,
          startAngle,
          shiftKey,
        );
        const nextRot = isLegacyEmoji ? (nextRaw === 0 ? 0 : -nextRaw) : nextRaw;
        previewRef.current?.({ type: "updateOverlay", id, patch: { rotation: nextRot } });
        return nextRot === startRot;
      });
      return;
    }

    const startDist = Math.hypot(e.clientX - cx, e.clientY - cy);
    if (stageKey === "hook") {
      const hookStyle = (curDoc.style.hook as Record<string, unknown> | undefined) ?? {};
      const startSize = typeof hookStyle.size === "number" ? hookStyle.size : 84;
      startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
        const nextSize = resizeSize("hook", startSize, startDist, Math.hypot(px - cx, py - cy));
        previewRef.current?.({ type: "setStyle", path: ["hook", "size"], value: nextSize });
        return nextSize === startSize;
      });
    } else if (stageKey.startsWith("subtitle:")) {
      const subStyle = (curDoc.style.subtitle as Record<string, unknown> | undefined) ?? {};
      const startSize = typeof subStyle.size === "number" ? subStyle.size : 104;
      startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
        const nextSize = resizeSize("subtitle", startSize, startDist, Math.hypot(px - cx, py - cy));
        previewRef.current?.({ type: "setStyle", path: ["subtitle", "size"], value: nextSize });
        return nextSize === startSize;
      });
    } else if (stageKey === "logo") {
      const logoRec = (curDoc.style.logo as Record<string, unknown> | undefined) ?? {};
      const startSize = typeof logoRec.size === "number" ? logoRec.size : 160;
      startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
        const nextSize = resizeSize("logo", startSize, startDist, Math.hypot(px - cx, py - cy));
        previewRef.current?.({ type: "setLogo", logo: { ...logoRec, size: nextSize } });
        return nextSize === startSize;
      });
    } else if (stageKey.startsWith("overlay:")) {
      const id = stageKey.slice("overlay:".length);
      const ov = curDoc.overlays.find((o) => o.id === id);
      if (!ov) return;
      if (ov.type === "shape") {
        const canvas = canvasRef.current;
        const canvasBox = canvas?.getBoundingClientRect();
        if (!canvasBox || canvasBox.width <= 0 || canvasBox.height <= 0) return;
        const sh = (ov.style ?? {}) as Record<string, unknown>;
        const startW = typeof sh.w === "number" ? sh.w : 260;
        const startH = typeof sh.h === "number" ? sh.h : 160;
        const shapeKind = typeof sh.shape === "string" ? sh.shape : "rect";
        startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py, shiftKey) => {
          const dxCanvas = ((px - e.clientX) / canvasBox.width) * 1080;
          const dyCanvas = ((py - e.clientY) / canvasBox.height) * CANVAS_H;
          const next = resizeBox(edge ?? "se", startW, startH, dxCanvas, dyCanvas, ov.rotation, {
            keepAspect: shiftKey,
            lineOnly: shapeKind === "line",
            maxW: 1920,
            maxH: shapeKind === "line" ? 80 : 1920,
          });
          previewRef.current?.({
            type: "updateOverlay",
            id,
            patch: { style: { ...ov.style, w: next.w, h: next.h } },
          });
          return next.w === startW && next.h === startH;
        });
        return;
      }
      const kind: StageElementKind =
        ov.type === "sticker"
          ? "sticker"
          : ov.type === "arrow"
            ? "arrow"
            : ov.type === "emoji"
              ? "emoji"
              : "label";
      const fallbackSize = kind === "label" ? LABEL_DEFAULT_SIZE : ARROW_OR_EMOJI_DEFAULT_SIZE;
      const startSize = typeof ov.style?.size === "number" ? ov.style.size : fallbackSize;
      const kfTarget = captureStickerKeyframeTarget(ov, outTimeRef.current);
      startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
        if (kfTarget) {
          const r = buildStickerKfResizeAction(kfTarget, startDist, Math.hypot(px - cx, py - cy));
          if (r.capped) setEditError("Batas 20 keyframe per stiker");
          else if (r.action) previewRef.current?.(r.action);
          return r.isNoop;
        }
        const nextSize = resizeSize(kind, startSize, startDist, Math.hypot(px - cx, py - cy));
        previewRef.current?.({
          type: "updateOverlay",
          id,
          patch: { style: { ...ov.style, size: nextSize } },
        });
        return nextSize === startSize;
      });
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    renderPreview.hide();
    if (e.button !== 0) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest("[data-handle]")) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const canvasBox = canvas.getBoundingClientRect();
    if (canvasBox.width <= 0 || canvasBox.height <= 0) return;

    const rects = collectStageRects();
    const stack = hitStack(e.clientX, e.clientY, rects);

    flushWheelCommit();
    if (stack.length === 0) {
      lastClickRef.current = null;
      if (selection?.kind === "part") {
        if (activePartIndex >= 0) onSelect({ kind: "part", index: activePartIndex });
        if (
          !locked &&
          !trimPending &&
          selection.index === activePartIndex &&
          (isCrop || isFitLayout)
        ) {
          const key = isCrop ? "x" : "y";
          const range = LAYOUT_PARAM_RANGES[isCrop ? "face_crop" : "fit_blur"][key];
          const startVal = isCrop ? cropX : fitY;
          startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
            const nextVal = isCrop
              ? faceCropPanX(startVal, px - e.clientX, canvasBox.width, videoAspect, cropZoom)
              : Math.round(
                  Math.max(
                    range.min,
                    Math.min(range.max, startVal + (py - e.clientY) / canvasBox.height),
                  ) * 1000,
                ) / 1000;
            previewRef.current?.({
              type: "setPartParam",
              index: activePartIndex,
              key,
              value: nextVal,
            });
            return nextVal === startVal;
          });
        }
      } else {
        onSelect(null);
      }
      return;
    }

    const prev = lastClickRef.current;
    const isRepeat =
      e.detail < 2 &&
      prev !== null &&
      Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= 4 &&
      stack.includes(prev.key);
    const keepOnDblClick = e.detail >= 2 && prev !== null && stack.includes(prev.key);
    const chosenKey =
      (isRepeat ? nextInStack(stack, prev.key) : keepOnDblClick ? prev.key : stack[0]) ?? stack[0];
    lastClickRef.current = { x: e.clientX, y: e.clientY, key: chosenKey };

    const nextSel = selectionFromStageKey(chosenKey);
    onSelect(nextSel);

    const chosenEl = getStageElementByKey(chosenKey);
    if (chosenEl && document.activeElement !== chosenEl) {
      chosenEl.focus({ preventScroll: true });
    }

    if (locked || trimPending || !chosenEl) return;

    const curDoc = docRef.current;
    const elRect = chosenEl.getBoundingClientRect();

    if (chosenKey.startsWith("overlay:")) {
      const id = chosenKey.slice("overlay:".length);
      const ov = curDoc.overlays.find((o) => o.id === id);
      if (!ov) return;
      const startNx = ov.x;
      const startNy = ov.y;
      const kfTarget = captureStickerKeyframeTarget(ov, outTimeRef.current);
      startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
        if (kfTarget) {
          const r = buildStickerKfDragAction(kfTarget, px - e.clientX, py - e.clientY, canvasBox.width, canvasBox.height);
          if (r.capped) setEditError("Batas 20 keyframe per stiker");
          else if (r.action) previewRef.current?.(r.action);
          return r.isNoop;
        }
        const dxScreen = px - e.clientX;
        const dyScreen = py - e.clientY;
        let finalDx = dxScreen;
        let finalDy = dyScreen;
        if (ov.type === "label") {
          const shifted: DOMRectLike = {
            left: elRect.left + dxScreen,
            top: elRect.top + dyScreen,
            right: elRect.right + dxScreen,
            bottom: elRect.bottom + dyScreen,
            width: elRect.width,
            height: elRect.height,
          };
          const snap = guideSnap(shifted, canvasBox, safeAreaRef.current);
          finalDx += snap.dx;
          finalDy += snap.dy;
          setActiveGuides(snap.guides);
        }
        const nx = clamp01(startNx + finalDx / canvasBox.width);
        const ny = clamp01(startNy + finalDy / canvasBox.height);
        previewRef.current?.({ type: "updateOverlay", id, patch: { x: nx, y: ny } });
        return nx === startNx && ny === startNy;
      });
    } else if (chosenKey === "hook" || chosenKey.startsWith("subtitle:")) {
      const styleKey = chosenKey === "hook" ? "hook" : "subtitle";
      const startTopPx = ((elRect.top - canvasBox.top) / canvasBox.height) * CANVAS_H;
      const heightPx = (elRect.height / canvasBox.height) * CANVAS_H;
      const prevPos = ((curDoc.style[styleKey] as Record<string, unknown> | undefined)?.position ??
        {}) as { anchor?: string; offset_y?: number };
      startPointerSession(e.pointerId, e.clientX, e.clientY, (_px, py) => {
        const dyPx = ((py - e.clientY) / canvasBox.height) * CANVAS_H;
        const pos = verticalPosition(startTopPx + dyPx, heightPx);
        previewRef.current?.({ type: "setStyle", path: [styleKey, "position"], value: pos });
        return pos.anchor === prevPos.anchor && pos.offset_y === prevPos.offset_y;
      });
    } else if (chosenKey === "logo") {
      const logoRec = (curDoc.style.logo as Record<string, unknown> | undefined) ?? {};
      const startAnchor = typeof logoRec.anchor === "string" ? logoRec.anchor : "top-right";
      startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
        const { nx, ny } = screenToCanvas(px, py, canvasBox);
        const nextAnchor = nearestLogoAnchor(nx, ny);
        previewRef.current?.({ type: "setLogo", logo: { ...logoRec, anchor: nextAnchor } });
        return nextAnchor === startAnchor;
      });
    }
  };

  const isStageKeySelected = (stageKey: string): boolean => {
    if (!selection) return false;
    if (stageKey === "hook") return selection.kind === "hook";
    if (stageKey.startsWith("subtitle:")) {
      return selection.kind === "line" && currentLineId !== null && selection.id === currentLineId;
    }
    if (stageKey.startsWith("overlay:")) {
      return selection.kind === "overlay" && selection.id === stageKey.slice("overlay:".length);
    }
    return false;
  };

  const handleElementKeyDown = (
    e: React.KeyboardEvent<HTMLElement>,
    stageKey: string,
  ) => {
    if (locked || trimPending || editing !== null) return;
    if (stageKey === "logo" || !isStageKeySelected(stageKey)) return;

    const isArrowX = e.key === "ArrowLeft" || e.key === "ArrowRight";
    const isArrowY = e.key === "ArrowUp" || e.key === "ArrowDown";
    if (!isArrowX && !isArrowY) return;

    if (stageKey === "hook" || stageKey.startsWith("subtitle:")) {
      if (!isArrowY) return; // Let ArrowLeft/ArrowRight bubble to playhead shortcuts
      e.preventDefault();
      e.stopPropagation();
      const styleKey = stageKey === "hook" ? "hook" : "subtitle";
      const stepPx = Math.round((e.shiftKey ? 0.05 : 0.01) * CANVAS_H);
      const dyPx = e.key === "ArrowUp" ? -stepPx : stepPx;
      const canvas = canvasRef.current;
      const el = e.currentTarget;
      const canvasBox = canvas?.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      let topPx: number;
      let heightPx: number;
      const cachedPos = kbdVertCacheRef.current[styleKey];
      const docPos = ((docRef.current.style[styleKey] as Record<string, unknown> | undefined)
        ?.position ?? {}) as { anchor?: string; offset_y?: number };
      const curPos = cachedPos ?? docPos;
      if (!cachedPos && canvasBox && canvasBox.height > 0 && elRect.height > 0) {
        topPx = ((elRect.top - canvasBox.top) / canvasBox.height) * CANVAS_H;
        heightPx = (elRect.height / canvasBox.height) * CANVAS_H;
      } else {
        heightPx =
          canvasBox && canvasBox.height > 0 && elRect.height > 0
            ? (elRect.height / canvasBox.height) * CANVAS_H
            : 80;
        const off = typeof curPos.offset_y === "number" ? curPos.offset_y : 120;
        topPx =
          curPos.anchor === "bottom"
            ? CANVAS_H - off - heightPx
            : curPos.anchor === "middle"
              ? CANVAS_H / 2 + off - heightPx / 2
              : off;
      }
      const nextPos = verticalPosition(topPx + dyPx, heightPx);
      if (nextPos.anchor === curPos.anchor && nextPos.offset_y === curPos.offset_y) return;
      kbdVertCacheRef.current[styleKey] = nextPos;
      previewRef.current?.({ type: "setStyle", path: [styleKey, "position"], value: nextPos });
      scheduleKbdCommit();
      return;
    }

    if (stageKey.startsWith("overlay:")) {
      e.preventDefault();
      e.stopPropagation();
      const id = stageKey.slice("overlay:".length);
      const ov = docRef.current.overlays.find((o) => o.id === id);
      if (!ov) return;
      if (captureStickerKeyframeTarget(ov, outTimeRef.current)) {
        const kfRes = buildStickerKfArrowAction(ov, outTimeRef.current, e.key, e.shiftKey, kbdOverlayCacheRef.current);
        if (kfRes.capped) setEditError("Batas 20 keyframe per stiker");
        else if (kfRes.action) { previewRef.current?.(kfRes.action); scheduleKbdCommit(); }
        return;
      }
      const base = kbdOverlayCacheRef.current[id] ?? { x: ov.x, y: ov.y };
      const step = e.shiftKey ? 0.05 : 0.01;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      const next = { x: clamp01(base.x + dx), y: clamp01(base.y + dy) };
      if (next.x === base.x && next.y === base.y) return;
      kbdOverlayCacheRef.current[id] = next;
      previewRef.current?.({
        type: "updateOverlay",
        id,
        patch: next,
      });
      scheduleKbdCommit();
    }
  };

  const startInlineEdit = (
    target:
      | { kind: "label"; id: string; original: string }
      | { kind: "hook"; original: string }
      | { kind: "subtitle"; id: number; original: string },
  ) => {
    if (locked || trimPending) return;
    flushKbdCommit();
    let resolved = target;
    const last = lastClickRef.current;
    const fromRecentClick =
      last !== null &&
      ((last.key === "hook" && selection?.kind === "hook") ||
        (last.key.startsWith("subtitle:") && selection?.kind === "line") ||
        (last.key.startsWith("overlay:") &&
          selection?.kind === "overlay" &&
          last.key === `overlay:${selection.id}`));
    if (fromRecentClick) {
      if (selection?.kind === "hook" && hookVisibleAt(effPreview.hook, outTime) && doc.hook_text.trim()) {
        resolved = { kind: "hook", original: doc.hook_text };
      } else if (
        selection?.kind === "line" &&
        currentLineId !== null &&
        selection.id === currentLineId &&
        subtitleText
      ) {
        resolved = { kind: "subtitle", id: currentLineId, original: activeSubLine?.text ?? subtitleText };
      } else if (selection?.kind === "overlay") {
        const ov = visibleOverlays.find((o) => o.id === selection.id && o.type === "label");
        if (ov && (ov.text ?? "").trim()) {
          resolved = { kind: "label", id: ov.id, original: ov.text ?? "" };
        }
      }
    }
    editingRef.current = resolved;
    setEditing(resolved);
    setEditDraft(resolved.original);
    setEditError(null);
  };

  const commitInlineEdit = (fromBlur = false) => {
    const cur = editingRef.current;
    if (!cur) return;
    if (editDraft.trim() === "") {
      if (cur.kind === "subtitle") {
        setEditError("Teks baris tidak boleh kosong. Pakai Hapus baris bila ingin membuangnya.");
        if (!fromBlur) return;
      }
      editingRef.current = null;
      setEditing(null);
      return;
    }
    editingRef.current = null;
    if (editDraft !== cur.original) {
      if (cur.kind === "label") {
        dispatchRef.current?.({ type: "updateOverlay", id: cur.id, patch: { text: editDraft } });
      } else if (cur.kind === "hook") {
        dispatchRef.current?.({ type: "setHookText", text: editDraft });
      } else {
        dispatchRef.current?.({ type: "updateLine", id: cur.id, text: editDraft });
      }
    }
    setEditing(null);
    setEditError(null);
  };

  const cancelInlineEdit = () => {
    if (!editingRef.current) return;
    editingRef.current = null;
    setEditing(null);
    setEditError(null);
  };

  const renderInlineTextarea = () => (
    <textarea
      ref={inlineRef}
      className="editor-stage-inline-input"
      value={editDraft}
      rows={Math.max(1, editDraft.split("\n").length)}
      onChange={(e) => {
        setEditDraft(e.target.value);
        if (editError) setEditError(null);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={() => commitInlineEdit(true)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancelInlineEdit();
          return;
        }
        if (e.key === "Enter") {
          if (e.shiftKey && (editing?.kind === "label" || editing?.kind === "hook")) {
            e.stopPropagation();
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          commitInlineEdit(false);
          return;
        }
        e.stopPropagation();
      }}
    />
  );

  return (
    <div className="editor-stage-inner">
      {matrixValues ? (
        <svg
          width={0}
          height={0}
          aria-hidden="true"
          style={{
            position: "absolute",
            width: 0,
            height: 0,
            overflow: "hidden",
            pointerEvents: "none",
          }}
        >
          <defs>
            <filter id={svgFilterId} colorInterpolationFilters="sRGB">
              <feColorMatrix type="matrix" values={matrixValues} />
            </filter>
          </defs>
        </svg>
      ) : null}
      <div
        className="editor-stage-viewport"
        onClick={(e) => {
          if (e.target === e.currentTarget) onSelect(null);
        }}
      >
        <div
          ref={canvasRef}
          className={`clip-source-video-wrap editor-stage-canvas${isCrop ? " is-crop" : " is-fit"}`}
          data-layout={layoutName}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={renderPreview.onPointerMove}
          onPointerLeave={renderPreview.onPointerLeave}
          onDragOver={(e) => {
            if (locked || trimPending) return;
            const types = e.dataTransfer?.types;
            if (
              types?.includes("application/x-kliplah-preset") ||
              types?.includes("application/x-kliplah-sticker")
            ) {
              e.preventDefault();
            }
          }}
          onDrop={(e) => {
            if (locked || trimPending) return;
            const canvas = canvasRef.current;
            if (!canvas) return;
            const box = canvas.getBoundingClientRect();
            if (box.width <= 0 || box.height <= 0) return;

            const stickerRaw = e.dataTransfer?.getData("application/x-kliplah-sticker");
            if (stickerRaw) {
              const payload = parseStickerDropPayload(stickerRaw);
              if (!payload) return;
              e.preventDefault();
              const { nx, ny } = screenToCanvas(e.clientX, e.clientY, box);
              if (payload.kind === "shape") {
                if (countShapes(docRef.current.overlays) >= MAX_SHAPES) return;
                const id = nextOverlayId();
                dispatchRef.current?.({
                  type: "addShape",
                  t: outTime,
                  shape: payload.shape,
                  x: nx,
                  y: ny,
                  id,
                });
                onSelect({ kind: "overlay", id });
                return;
              }
              if (countStickers(docRef.current.overlays) >= MAX_STICKERS) return;
              const id = nextOverlayId();
              dispatchRef.current?.({
                type: "addSticker",
                t: outTime,
                source: payload.source,
                size: payload.size,
                x: nx,
                y: ny,
                id,
              });
              onSelect({ kind: "overlay", id });
              return;
            }

            const presetId = e.dataTransfer?.getData("application/x-kliplah-preset");
            if (!presetId) return;
            const preset = TEXT_PRESETS.find((p) => p.id === presetId);
            if (!preset) return;
            e.preventDefault();
            const { nx, ny } = screenToCanvas(e.clientX, e.clientY, box);
            const id = nextOverlayId();
            dispatchRef.current?.({ type: "addLabel", t: outTime, preset, x: nx, y: ny, id });
            onSelect({ kind: "overlay", id });
          }}
        >
          <div data-testid="stage-video-fx" className="editor-stage-video-fx" style={fxVisual.wrapStyle}>
            {!isCrop ? (
              <canvas
                ref={blurCanvasRef}
                className={`clip-source-backdrop${layoutName === "fit_solid" ? " is-solid" : ""}`}
                style={
                  solidColor || (layoutName !== "fit_solid" && svgFilterUrl)
                    ? {
                        ...(solidColor ? { backgroundColor: solidColor } : {}),
                        ...(layoutName !== "fit_solid" && svgFilterUrl
                          ? { filter: `${svgFilterUrl} blur(14px) brightness(0.7)` }
                          : {}),
                      }
                    : undefined
                }
                width={48}
                height={85}
                aria-hidden="true"
              />
            ) : null}

            {activeSegment ? (
              <video
                ref={videoRef}
                className="clip-source-video"
                style={
                  isCrop
                    ? {
                        objectFit: "cover",
                        objectPosition: `${cropObjectPositionPct(cropX, videoAspect)}% 50%`,
                        transform: cropZoom > 1 ? `scale(${cropZoom})` : undefined,
                        ...(svgFilterUrl ? { filter: svgFilterUrl } : {}),
                      }
                    : {
                        objectFit: "contain",
                        transform: fitTransform,
                        ...(svgFilterUrl ? { filter: svgFilterUrl } : {}),
                      }
                }
                preload="metadata"
                playsInline
                {...videoProps}
              />
            ) : null}
          </div>

          {fxVisual.colorStyle ? (
            <div data-testid="stage-fx-color" className="editor-stage-fx-color" style={fxVisual.colorStyle} aria-hidden="true" />
          ) : null}

          {mediaError ? (
            <div className="editor-stage-media-error" role="status">
              {mediaError}
            </div>
          ) : null}

          {hookVisibleAt(effPreview.hook, outTime) && doc.hook_text.trim() ? (() => {
            const hookCfg = (doc.style.hook as Record<string, unknown> | undefined) ?? {};
            const hookAnim = (hookCfg.animation as { in?: string; out?: string } | undefined) ?? {};
            const hIn = hookAnim.in ?? "none";
            const hOut = hookAnim.out ?? "none";
            const hasHookAnim = !reducedMotion && (hIn !== "none" || hOut !== "none");
            const hookBoxOnOuter = effPreview.hook.box.enabled && (!hasHookAnim || editing?.kind === "hook");
            const hookBoxOnInner = effPreview.hook.box.enabled && hasHookAnim && editing?.kind !== "hook";
            const hTotal =
              typeof effPreview.hook.durationSec === "number"
                ? effPreview.hook.durationSec
                : duration;
            const wrappedHook = wrapText(doc.hook_text, hookMaxWidth(effPreview.hook.assSize));
            const hState = inOutAnimState(
              hIn,
              hOut,
              outTime,
              hTotal,
              wrappedHook.replace(/\n/g, "").length,
              reducedMotion,
            );
            const hookTextNode =
              hState.chars !== null ? (
                <>
                  {wrappedHook.slice(0, hState.chars)}
                  <span style={{ opacity: 0 }}>{wrappedHook.slice(hState.chars)}</span>
                </>
              ) : (
                wrappedHook
              );
            return (
              <div
                role="group"
                tabIndex={0}
                aria-label={`Hook: ${doc.hook_text}`}
                data-stage-key="hook"
                className={`clip-hook-overlay editor-stage-el${
                  selection?.kind === "hook" && !previewVisible ? " is-selected" : ""
                }`}
                style={{
                  ...anchorPositionStyle(effPreview.hook.anchor, effPreview.hook.offsetPct),
                  fontSize: `${effPreview.hook.fontPct}cqh`,
                  lineHeight: `${effPreview.hook.lineHeightPct}cqh`,
                  fontFamily: effPreview.fontFamily,
                  whiteSpace: "pre-line",
                  maxWidth: "none",
                  ...(hookBoxOnOuter ? boxOverlayStyle(effPreview.hook.box) : {}),
                  color: effPreview.hook.color,
                  textShadow: buildHookTextShadow(
                    effPreview.hook.outlineColor,
                    effPreview.hook.outlineWidthPx,
                  ),
                }}
                onKeyDown={(e) => handleElementKeyDown(e, "hook")}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  startInlineEdit({ kind: "hook", original: doc.hook_text });
                }}
              >
                {editing?.kind === "hook" ? (
                  renderInlineTextarea()
                ) : (
                  <span
                    className="editor-anim-inner"
                    style={{
                      display: "inline-block",
                      transformOrigin: "center",
                      ...(hookBoxOnInner ? boxOverlayStyle(effPreview.hook.box) : {}),
                      ...animStyle(hState),
                    }}
                  >
                    {hookTextNode}
                  </span>
                )}
                {selection?.kind === "hook" && editing?.kind !== "hook" && !previewVisible ? (
                  <StageHandles
                    onHandlePointerDown={(e, m) => handleHandlePointerDown(e, m, "hook")}
                  />
                ) : null}
              </div>
            );
          })() : null}

          {subtitleText ? (() => {
            const subCfg = (doc.style.subtitle as Record<string, unknown> | undefined) ?? {};
            const clipAnim = (subCfg.animation as { mode?: "none" | "word" | "active"; type?: string } | undefined) ?? {
              mode: "none",
              type: "pop",
            };
            const fullSubLine =
              currentLineId !== null
                ? doc.subtitles.find((l) => l.id === currentLineId) ?? null
                : null;
            const effAnim = fullSubLine?.animation ?? clipAnim;
            const isAnimatedSub = (effAnim.mode ?? "none") !== "none";
            const subAssSize = typeof subCfg.size === "number" ? subCfg.size : 104;
            return (
              <div
                role="group"
                tabIndex={0}
                aria-label={`Subtitel: ${subtitleText}`}
                data-stage-key={currentLineId !== null ? `subtitle:${currentLineId}` : "subtitle:0"}
                className={`clip-subtitle-overlay editor-stage-el${
                  selection?.kind === "line" &&
                  currentLineId !== null &&
                  selection.id === currentLineId &&
                  !previewVisible
                    ? " is-selected"
                    : ""
                }`}
                style={{
                  ...anchorPositionStyle(effPreview.subtitle.anchor, effPreview.subtitle.offsetPct),
                  left: `${SUBTITLE_MARGIN_PCT}%`,
                  right: `${SUBTITLE_MARGIN_PCT}%`,
                  textWrap: isAnimatedSub ? undefined : "balance",
                  fontFamily: effPreview.fontFamily,
                  ...(effPreview.subtitle.box.enabled
                    ? boxOverlayStyle(effPreview.subtitle.box)
                    : {}),
                  color: effPreview.subtitle.color,
                  fontSize: `${effPreview.subtitle.fontPct}cqh`,
                  lineHeight: `${effPreview.subtitle.lineHeightPct}cqh`,
                  textTransform: effPreview.subtitle.uppercase ? "uppercase" : undefined,
                  textShadow: buildHookTextShadow(
                    effPreview.subtitle.outlineColor,
                    effPreview.subtitle.outlineWidthPx,
                  ),
                }}
                onKeyDown={(e) =>
                  handleElementKeyDown(
                    e,
                    currentLineId !== null ? `subtitle:${currentLineId}` : "subtitle:0",
                  )
                }
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (currentLineId !== null) {
                    startInlineEdit({
                      kind: "subtitle",
                      id: currentLineId,
                      original: activeSubLine?.text ?? subtitleText,
                    });
                  }
                }}
              >
                {editing?.kind === "subtitle" && currentLineId !== null && editing.id === currentLineId ? (
                  renderInlineTextarea()
                ) : fullSubLine ? (
                  <AnimatedCaption
                    line={fullSubLine}
                    clipAnimation={{
                      mode: clipAnim.mode ?? "none",
                      type: clipAnim.type ?? "pop",
                    }}
                    outTime={outTime}
                    style={{
                      fontFamily: effPreview.fontFamily,
                      size: subAssSize,
                      color: effPreview.subtitle.color,
                      highlightColor:
                        typeof subCfg.highlight_color === "string"
                          ? subCfg.highlight_color
                          : "#FFE14D",
                      mode: subCfg.mode === "highlight_word" ? "highlight_word" : "line",
                      uppercase: effPreview.subtitle.uppercase,
                      languageMode:
                        subCfg.language_mode === "bilingual" || subCfg.language_mode === "original"
                          ? subCfg.language_mode
                          : "target",
                    }}
                    language={ctx.language ?? null}
                    reducedMotion={reducedMotion}
                  />
                ) : (
                  subtitleText
                )}
                {selection?.kind === "line" &&
                currentLineId !== null &&
                selection.id === currentLineId &&
                editing?.kind !== "subtitle" &&
                !previewVisible ? (
                  <StageHandles
                    onHandlePointerDown={(e, m) =>
                      handleHandlePointerDown(e, m, `subtitle:${currentLineId}`)
                    }
                  />
                ) : null}
              </div>
            );
          })() : null}

          {visibleOverlays.map((o) => {
            const isSelected = selection?.kind === "overlay" && selection.id === o.id;
            const stageKey = `overlay:${o.id}`;
            if (o.type === "label") {
              if (!(o.text ?? "").trim()) return null;
              const lblSize =
                typeof o.style?.size === "number" ? o.style.size : LABEL_DEFAULT_SIZE;
              const lblColor =
                typeof o.style?.color === "string" ? o.style.color : LABEL_DEFAULT_COLOR;
              const box = o.style?.box;
              const boxStyle = box?.enabled
                ? boxOverlayStyle({
                    enabled: true,
                    color:
                      typeof box.color === "string" ? box.color : LABEL_DEFAULT_BOX_COLOR,
                    opacity:
                      typeof box.opacity === "number"
                        ? box.opacity
                        : LABEL_DEFAULT_BOX_OPACITY,
                    padding:
                      typeof box.padding === "number"
                        ? box.padding
                        : LABEL_DEFAULT_BOX_PADDING,
                  })
                : {};
              const lblAnim = (o.style?.animation as { in?: string; out?: string } | undefined) ?? {};
              const lIn = lblAnim.in ?? "none";
              const lOut = lblAnim.out ?? "none";
              const hasLabelAnim = !reducedMotion && (lIn !== "none" || lOut !== "none");
              const isEditingLabel = editing?.kind === "label" && editing.id === o.id;
              return (
                <div
                  key={o.id}
                  role="group"
                  tabIndex={0}
                  aria-label={`Label: ${o.text ?? ""}`}
                  data-stage-key={stageKey}
                  className={`clip-label-overlay editor-stage-el${
                    isSelected && !previewVisible ? " is-selected" : ""
                  }`}
                  style={{
                    left: `${o.x * 100}%`,
                    top: `${o.y * 100}%`,
                    transform: `translate(-50%, -50%) rotate(${-o.rotation}deg)`,
                    fontSize: `${assSizeToCqh(lblSize, effPreview.emScale)}cqh`,
                    lineHeight: `${assLineHeightCqh(lblSize)}cqh`,
                    color: lblColor,
                    fontFamily: effPreview.fontFamily,
                    ...(!hasLabelAnim || isEditingLabel ? boxStyle : {}),
                  }}
                  onKeyDown={(e) => handleElementKeyDown(e, stageKey)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startInlineEdit({ kind: "label", id: o.id, original: o.text ?? "" });
                  }}
                >
                  {isEditingLabel ? (
                    renderInlineTextarea()
                  ) : (() => {
                    const lState = inOutAnimState(
                      lIn,
                      lOut,
                      outTime - o.start,
                      o.end - o.start,
                      (o.text ?? "").length,
                      reducedMotion,
                    );
                    const lblText = o.text ?? "";
                    return (
                      <span
                        className="editor-anim-inner"
                        style={{
                          display: "inline-block",
                          transformOrigin: "center",
                          ...(hasLabelAnim ? boxStyle : {}),
                          ...animStyle(lState),
                        }}
                      >
                        {lState.chars !== null ? (
                          <>
                            {lblText.slice(0, lState.chars)}
                            <span style={{ opacity: 0 }}>{lblText.slice(lState.chars)}</span>
                          </>
                        ) : (
                          lblText
                        )}
                      </span>
                    );
                  })()}
                  {isSelected &&
                  !(editing?.kind === "label" && editing.id === o.id) &&
                  !previewVisible ? (
                    <StageHandles
                      withRotate
                      onHandlePointerDown={(e, m) => handleHandlePointerDown(e, m, stageKey)}
                    />
                  ) : null}
                </div>
              );
            }

            if (o.type === "shape") {
              const shapeKind =
                typeof (o.style as Record<string, unknown> | undefined)?.shape === "string"
                  ? String((o.style as Record<string, unknown>).shape)
                  : "rect";
              return (
                <StageShape
                  key={o.id}
                  overlay={o}
                  stageKey={stageKey}
                  outTime={outTime}
                  reducedMotion={reducedMotion}
                  isSelected={isSelected}
                  previewVisible={previewVisible}
                  onKeyDown={(e) => handleElementKeyDown(e, stageKey)}
                >
                  {isSelected && !previewVisible ? (
                    <StageHandles
                      withRotate
                      handleMode={shapeKind === "line" ? "line" : "box"}
                      onHandlePointerDown={(e, m, edge) =>
                        handleHandlePointerDown(e, m, stageKey, edge)
                      }
                    />
                  ) : null}
                </StageShape>
              );
            }

            if (o.type === "sticker") {
              return (
                <StageSticker
                  key={o.id}
                  overlay={o}
                  stageKey={stageKey}
                  outTime={outTime}
                  reducedMotion={reducedMotion}
                  isSelected={isSelected}
                  previewVisible={previewVisible}
                  onKeyDown={(e) => handleElementKeyDown(e, stageKey)}
                >
                  {isSelected && !previewVisible ? (
                    <StageHandles
                      withRotate
                      onHandlePointerDown={(e, m, edge) =>
                        handleHandlePointerDown(e, m, stageKey, edge)
                      }
                    />
                  ) : null}
                </StageSticker>
              );
            }

            if (o.type === "arrow") {
              return (
                <LegacyArrow
                  key={o.id}
                  overlay={o}
                  stageKey={stageKey}
                  isSelected={isSelected}
                  previewVisible={previewVisible}
                  onKeyDown={(e) => handleElementKeyDown(e, stageKey)}
                >
                  {isSelected && !previewVisible ? (
                    <StageHandles
                      withRotate
                      onHandlePointerDown={(e, m, edge) =>
                        handleHandlePointerDown(e, m, stageKey, edge)
                      }
                    />
                  ) : null}
                </LegacyArrow>
              );
            }

            const emoSize =
              typeof o.style?.size === "number" ? o.style.size : ARROW_OR_EMOJI_DEFAULT_SIZE;
            const emoUrl = emojiFileUrl(o.emoji ?? "");
            return (
              <div
                key={o.id}
                role="group"
                tabIndex={0}
                aria-label="Emoji"
                data-stage-key={stageKey}
                className={`editor-stage-legacy-emoji editor-stage-el${
                  isSelected && !previewVisible ? " is-selected" : ""
                }`}
                style={{
                  left: `${o.x * 100}%`,
                  top: `${o.y * 100}%`,
                  width: `${(emoSize / 1080) * 100}%`,
                  height: `${(emoSize / 1920) * 100}%`,
                  transform: `translate(-50%, -50%) rotate(${o.rotation}deg)`,
                }}
                onKeyDown={(e) => handleElementKeyDown(e, stageKey)}
              >
                {emoUrl ? (
                  <img
                    src={emoUrl}
                    alt={o.emoji ?? "Emoji"}
                    className="editor-stage-sticker-img"
                    draggable={false}
                  />
                ) : (
                  o.emoji ?? "Emoji"
                )}
                {isSelected && !previewVisible ? (
                  <StageHandles
                    withRotate
                    onHandlePointerDown={(e, m, edge) =>
                      handleHandlePointerDown(e, m, stageKey, edge)
                    }
                  />
                ) : null}
              </div>
            );
          })}

          {logoObj ? (
            <div
              role="group"
              tabIndex={0}
              aria-label="Logo"
              data-stage-key="logo"
              className={`editor-stage-logo editor-stage-el${
                selection?.kind === "logo" && !previewVisible ? " is-selected" : ""
              }`}
              style={{
                ...logoAnchorStyle(logoObj.anchor),
                width: `${(logoObj.size / 1080) * 100}%`,
              }}
              onKeyDown={(e) => handleElementKeyDown(e, "logo")}
            >
              <img
                src={logoObj.url}
                alt="Logo klip"
                className="editor-stage-logo-img"
                style={{ opacity: logoObj.opacity }}
                draggable={false}
              />
              {selection?.kind === "logo" && !previewVisible ? (
                <StageHandles
                  onHandlePointerDown={(e, m) => handleHandlePointerDown(e, m, "logo")}
                />
              ) : null}
            </div>
          ) : null}

          {activeGuides.includes("vcenter") ? (
            <div
              className="editor-stage-guide is-vertical"
              data-guide="vcenter"
              aria-hidden="true"
              style={{ left: "50%" }}
            />
          ) : null}
          {activeGuides.includes("hcenter") ? (
            <div
              className="editor-stage-guide is-horizontal"
              data-guide="hcenter"
              aria-hidden="true"
              style={{ top: "50%" }}
            />
          ) : null}
          {activeGuides.includes("safe-top") ? (
            <div
              className="editor-stage-guide is-horizontal"
              data-guide="safe-top"
              aria-hidden="true"
              style={{ top: `${SAFE_AREA.topPct}%` }}
            />
          ) : null}
          {activeGuides.includes("safe-bottom") ? (
            <div
              className="editor-stage-guide is-horizontal"
              data-guide="safe-bottom"
              aria-hidden="true"
              style={{ top: `${100 - SAFE_AREA.bottomPct}%` }}
            />
          ) : null}
          {activeGuides.includes("safe-right") ? (
            <div
              className="editor-stage-guide is-vertical"
              data-guide="safe-right"
              aria-hidden="true"
              style={{ left: `${100 - SAFE_AREA.rightPct}%` }}
            />
          ) : null}

          {safeArea ? (
            <div
              className="editor-safe-area"
              aria-hidden="true"
              style={{
                top: `${SAFE_AREA.topPct}%`,
                bottom: `${SAFE_AREA.bottomPct}%`,
                right: `${SAFE_AREA.rightPct}%`,
                left: "0%",
              }}
            />
          ) : null}

          <StickerMotionPath overlay={selectedSticker} outTime={outTime} />

          <ZoomCenterOverlay
            selectedZoom={selectedZoom}
            fxScale={fxVisual.scale}
            fxX0={fxVisual.x0}
            fxY0={fxVisual.y0}
            dragging={draggingZoomCenter}
            locked={locked}
            trimPending={trimPending}
            canvasRef={canvasRef}
            previewRef={previewRef}
            scheduleKbdCommit={scheduleKbdCommit}
            onDragChange={setDraggingZoomCenter}
            startPointerSession={startPointerSession}
          />

          <RenderPreviewLayer view={renderPreview.view} />
        </div>
      </div>

      <div className="editor-stage-controls">
        <div className="editor-stage-transport">
          <button
            type="button"
            className="editor-btn editor-icon-btn"
            aria-label="Ke awal"
            title="Ke awal"
            onClick={() => playback.seek(0)}
          >
            <IconToStart />
          </button>
          <button
            type="button"
            className="editor-btn editor-icon-btn"
            aria-label="Mundur 1 bingkai"
            title="Mundur 1 bingkai"
            onClick={() => playback.stepFrame(-1)}
          >
            <IconStepBack />
          </button>
          <button
            type="button"
            className="editor-btn editor-icon-btn is-active"
            aria-label={playing ? "Jeda" : "Putar"}
            title={playing ? "Jeda" : "Putar"}
            onClick={() => playback.toggle()}
          >
            {playing ? <IconPause /> : <IconPlay />}
          </button>
          <button
            type="button"
            className="editor-btn editor-icon-btn"
            aria-label="Maju 1 bingkai"
            title="Maju 1 bingkai"
            onClick={() => playback.stepFrame(1)}
          >
            <IconStepForward />
          </button>
          <span className="tabular editor-stage-clock">
            {`${formatClock(outTime)} / ${formatClock(duration)}`}
          </span>
        </div>

        <div className="editor-stage-toggles">
          <button
            type="button"
            className={`editor-btn${safeArea ? " is-active" : ""}`}
            aria-pressed={safeArea}
            onClick={onToggleSafeArea}
          >
            Area aman
          </button>
        </div>
      </div>

      {editError ? (
        <div className="editor-stage-inline-error" role="alert">
          {editError}
        </div>
      ) : null}

      {speakerEmojiEnabled || isFacecamLayout ? (
        <div className="editor-stage-notes">
          {speakerEmojiEnabled ? (
            <p className="key-footnote">Emoji pembicara terlihat setelah render</p>
          ) : null}
          {isFacecamLayout ? (
            <>
              <p className="key-footnote">
                Pratinjau kira-kira; susunan facecam terlihat setelah render
              </p>
              <p className="key-footnote">Atur bingkai ini di panel Properti</p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
