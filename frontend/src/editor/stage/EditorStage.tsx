import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { assetFileUrl, type FontOption } from "../../api/system";
import {
  activeLayoutAt,
  activeSubtitleAt,
  activeSubtitleLineAt,
  hookVisibleAt,
  previewStyleFromEffective,
  subtitleMarginPct,
} from "../../lib/clipPreview";
import { usePreviewFonts } from "../../lib/usePreviewFonts";
import { LAYOUT_PARAM_RANGES } from "../../lib/layoutEdit";
import { shownPeople } from "../../lib/peopleSplit";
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
import { drawBlurBackdrop, type UseClipPlaybackResult } from "../../lib/useClipPlayback";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { useOutputCanvas } from "../CanvasContext";
import { MAX_CANVAS_WIDTH, toCanvasOffset } from "../canvas";
import { lineCaptionLanguage } from "../captionLanguage";
import { colorMatrix, readClipFilter, resolveFilter } from "../colorFilter";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import { typedCharCount } from "../textAnimation";
import { TEXT_PRESETS } from "../textPresets";
import type { EffectPreviewTarget } from "../effectPreview";
import { useReducedMotion } from "../useReducedMotion";
import { EffectFxLayer } from "./EffectFxLayer";
import { useEffectPreviewStage } from "./useEffectPreviewStage";
import { computeStageVideoFx, ZoomCenterOverlay } from "./ZoomCenterOverlay";
import {
  guideSnap,
  hitStack,
  logoAnchorStyle,
  MAX_SHAPE_HEIGHT,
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
import { useStageFraming } from "./useStageFraming";
import { PeopleSplitLayer } from "./PeopleSplitLayer";
import { PictureArea } from "./PictureArea";
import { TitlePanelLayer } from "./TitlePanelLayer";
import { NameLabelLayer } from "./NameLabelLayer";
import { usePanelScene } from "./usePanelScene";
import { usePeopleSplitGestures } from "./usePeopleSplitGestures";
import {
  IconPause,
  IconPlay,
  IconStepBack,
  IconStepForward,
  IconToStart,
} from "../icons";
import { TextEffects, toTextEffectStyle } from "./TextEffects";
import { MonitorVolume } from "./MonitorVolume";
import { RenderPreviewLayer } from "./RenderPreviewLayer";
import { useRenderPreview } from "./useRenderPreview";
import { AnimatedTextOverlay } from "./AnimatedTextOverlay";
import { keywordsBefore, resolveCaptionLook } from "../keyword/captionLook";
import { titleLanguage } from "../keyword/keywordDoc";
import { titleMarks } from "../keyword/titleMarks";
import { StageCaption } from "./StageCaption";
import { TextBoxLayer, resolveStageSubtitleBox } from "./TextBoxLayer";
import { centeredBoxRects } from "../textBox";
import {
  LABEL_DEFAULT_SIZE,
  anchorPositionStyle,
  hookTextStyle,
  labelBoxData,
  labelTextStyle,
  subtitleTextStyle,
} from "./textOverlayStyle";
import { LegacyArrow, StageShape } from "./StageShape";
import { StageSourceLabel } from "./StageSourceLabel";
import { useStageSourceLabel } from "./useStageSourceLabel";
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

const EMPTY_PARAMS: Record<string, unknown> = {};

export interface EditorStageProps {
  clipId?: string;
  /** Changes whenever the rendered clip would look different. */
  docRevision?: number | string;
  sourceLabelText?: string;
  flushNow?: () => Promise<boolean>;
  doc: EditDoc;
  ctx: DocContext;
  playback: UseClipPlaybackResult;
  fonts?: ReadonlyArray<FontOption>;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  safeArea: boolean;
  onToggleSafeArea: () => void;
  stageActions?: ReactNode;
  dispatch?: (action: EditAction) => void;
  preview?: (action: EditAction) => void;
  commit?: () => void;
  cancel?: () => void;
  locked?: boolean;
  trimPending?: boolean;
  showOriginal?: boolean;
  projectStyle?: Record<string, unknown>;
  effectPreview?: EffectPreviewTarget | null;
}

const DRAG_THRESHOLD_PX = 3;
const KBD_DEBOUNCE_MS = 400;
const ARROW_OR_EMOJI_DEFAULT_SIZE = 160;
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

function selectionFromStageKey(key: string): Selection {
  if (key === "hook") return { kind: "hook" };
  if (key === "logo") return { kind: "logo" };
  if (key === "source") return { kind: "source" };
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
  sourceLabelText = "",
  flushNow,
  doc,
  ctx,
  playback,
  fonts,
  selection,
  onSelect,
  safeArea,
  onToggleSafeArea,
  stageActions,
  dispatch,
  preview,
  commit,
  cancel,
  locked = false,
  trimPending = false,
  showOriginal = false,
  projectStyle,
  effectPreview = null,
}: EditorStageProps) {
  const {
    videoRef,
    blurCanvasRef,
    activeSegment,
    outTime,
    duration,
    playing,
    mediaError,
    play: _play,
    videoProps,
  } = playback;
  void _play;

  const outputCanvas = useOutputCanvas();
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
  const rawLogo = doc.style.logo as Record<string, unknown> | null | undefined;
  const logoObj =
    rawLogo &&
    typeof rawLogo === "object" &&
    rawLogo.enabled !== false &&
    (typeof rawLogo.url === "string" || typeof rawLogo.asset_id === "string")
      ? {
          url: typeof rawLogo.url === "string" ? rawLogo.url : assetFileUrl(String(rawLogo.asset_id)),
          anchor: typeof rawLogo.anchor === "string" ? rawLogo.anchor : "top-right",
          size: typeof rawLogo.size === "number" ? rawLogo.size : 160,
          opacity: typeof rawLogo.opacity === "number" ? rawLogo.opacity : 0.9,
        }
      : null;
  const panelScene = usePanelScene({
    title: doc.hook_text, marks: doc.hook_marks, language: titleLanguage(doc, ctx),
    style: doc.style, segments: doc.layout_segments, canvas: outputCanvas,
    sourceLabel: doc.source_label_on ? sourceLabelText : "", logo: logoObj, projectStyle,
  });
  const fxVisual = useMemo(
    () => computeStageVideoFx(outTime, doc.effects, doc.layout_segments, draggingZoomCenter, panelScene.area),
    [outTime, doc.effects, doc.layout_segments, draggingZoomCenter, panelScene.area],
  );
  const previewFx = useEffectPreviewStage(draggingZoomCenter ? null : effectPreview, panelScene.area);
  const rawWrapStyle = previewFx ? previewFx.wrapStyle : fxVisual.wrapStyle;
  const effectiveFilter = previewFx ? previewFx.filter : fxVisual.filter;
  const effectiveWrapStyle = effectiveFilter
    ? { ...rawWrapStyle, filter: effectiveFilter }
    : rawWrapStyle;
  const effectiveColorStyle = previewFx ? previewFx.colorStyle : fxVisual.colorStyle;
  const baseGlitch = previewFx ? previewFx.glitch : fxVisual.glitch;
  const activeGlitch = draggingZoomCenter ? 0 : baseGlitch;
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

  const reducedMotion = useReducedMotion();

  const effPreview = useMemo(
    () => previewStyleFromEffective(doc.style, fonts, outputCanvas),
    [doc.style, fonts, outputCanvas],
  );

  usePreviewFonts([effPreview.fontFamily, effPreview.hook.fontFamily, effPreview.subtitle.highlightFont, ...panelScene.fonts]);
  const sourceLabel = useStageSourceLabel(doc, sourceLabelText, projectStyle, preview, panelScene.corners.source);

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
  const isCrop = layoutName === "face_crop" || layoutName === "gameplay_full";
  const isFitLayout = layoutName === "fit_blur" || layoutName === "fit_solid";
  const isFacecamLayout = FACECAM_LAYOUT_SET.has(layoutName);
  const activeParams = activeLayout?.params ?? EMPTY_PARAMS;
  const splitPeople = useMemo(() => shownPeople(layoutName, activeParams), [layoutName, activeParams]);
  const isSplit = splitPeople.length > 0;
  const framing = useStageFraming({
    layout: layoutName,
    params: activeParams,
    sourceSize: playback.sourceSize,
    outputCanvas: panelScene.area,
  });
  const canvasStyle: CSSProperties & { "--canvas-ratio": string } = {
    aspectRatio: `${outputCanvas.width} / ${outputCanvas.height}`,
    "--canvas-ratio": String(outputCanvas.width / outputCanvas.height),
  };
  const fitScale =
    isFitLayout && typeof activeParams.scale === "number" ? activeParams.scale : 1;

  const bgRecord = doc.style.background as Record<string, unknown> | undefined;
  const solidColor =
    layoutName === "fit_solid"
      ? typeof activeParams.color === "string"
        ? activeParams.color
        : typeof bgRecord?.color === "string"
          ? bgRecord.color
          : undefined
      : undefined;

  const cropZoom =
    typeof activeParams.zoom === "number" && activeParams.zoom > 1 ? activeParams.zoom : 1;

  const showBlur = (!isCrop && !isSplit) || framing.needsBlur;
  useEffect(() => {
    if (!playing && showBlur) drawBlurBackdrop(blurCanvasRef.current, videoRef.current);
  }, [playing, showBlur, playback.sourceSize, panelScene.area.width, panelScene.area.height, blurCanvasRef, videoRef]);

  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelZoomCacheRef = useRef<number | null>(null);
  const split = usePeopleSplitGestures({
    canvasRef,
    active:
      isSplit && !locked && !trimPending && selection?.kind === "part" && selection.index === activePartIndex,
    index: activePartIndex,
    people: splitPeople,
    sourceSize: playback.sourceSize,
    outputCanvas: panelScene.area,
    preview,
    commit,
  });
  const flushSplitWheel = split.flush;
  const flushWheelCommit = useCallback(() => {
    flushSplitWheel();
    if (wheelTimerRef.current !== null) {
      clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = null;
      wheelZoomCacheRef.current = null;
      commitRef.current?.();
    }
  }, [flushSplitWheel]);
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

    // Click priority follows what is drawn on top: source label, active overlays (top visual layer first), the rest.
    keysTopToBottom.push("source");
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
    onDone?: (clicked: boolean) => void,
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
      onDone?.(!cancelled && !session.moved);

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
    } else if (stageKey === "source") {
      startPointerSession(e.pointerId, e.clientX, e.clientY, sourceLabel.resize(cx, cy, startDist));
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
          const dxCanvas = ((px - e.clientX) / canvasBox.width) * outputCanvas.width;
          const dyCanvas = ((py - e.clientY) / canvasBox.height) * outputCanvas.height;
          const next = resizeBox(edge ?? "se", startW, startH, dxCanvas, dyCanvas, ov.rotation, {
            keepAspect: shiftKey,
            lineOnly: shapeKind === "line",
            maxW: MAX_CANVAS_WIDTH,
            maxH: shapeKind === "line" ? 80 : MAX_SHAPE_HEIGHT,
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
        if (split.active) {
          startPointerSession(e.pointerId, e.clientX, e.clientY, split.beginDrag(e.clientX, e.clientY));
        } else if (
          !locked &&
          !trimPending &&
          selection.index === activePartIndex &&
          (isCrop || isFitLayout)
        ) {
          const touchedAxes = new Set<string>();
          const startValues: Record<string, unknown> = {
            x: typeof activeParams.x === "number" ? activeParams.x : 0.5,
            focus_y: activeParams.focus_y,
            y: typeof activeParams.y === "number" ? activeParams.y : layoutName === "fit_solid" ? -0.15 : 0,
          };
          startPointerSession(e.pointerId, e.clientX, e.clientY, (px, py) => {
            const dxCanvas = ((px - e.clientX) / canvasBox.width) * outputCanvas.width;
            const dyCanvas = ((py - e.clientY) / canvasBox.height) * outputCanvas.height;
            const patch = framing.drag(dxCanvas, dyCanvas);
            const entries = Object.entries(patch);
            for (const key of Object.keys(patch)) touchedAxes.add(key);
            if (entries.length === 0) return true;
            for (const key of touchedAxes) {
              if (!Object.prototype.hasOwnProperty.call(patch, key)) {
                previewRef.current?.({
                  type: "setPartParam",
                  index: activePartIndex,
                  key,
                  value: startValues[key],
                });
              }
            }
            for (const [key, value] of entries) {
              previewRef.current?.({
                type: "setPartParam",
                index: activePartIndex,
                key,
                value,
              });
            }
            return false;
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
    const canDrag = !locked && !trimPending;
    const nextKey = (isRepeat ? nextInStack(stack, prev.key) : null) ?? stack[0];
    const chosenKey = keepOnDblClick || (isRepeat && canDrag) ? prev.key : nextKey;
    const pick = (key: string) => {
      lastClickRef.current = { x: e.clientX, y: e.clientY, key };
      onSelect(selectionFromStageKey(key));
      const el = getStageElementByKey(key);
      if (el && document.activeElement !== el) el.focus({ preventScroll: true });
      return el;
    };
    const chosenEl = pick(chosenKey);

    if (!canDrag || !chosenEl) return;
    // A second press may start a drag, so the element underneath is picked only once it proves to be a click.
    const startDrag = (onFrame: (px: number, py: number) => boolean) =>
      startPointerSession(e.pointerId, e.clientX, e.clientY, onFrame, (clicked) => {
        if (clicked && isRepeat) pick(nextKey);
      });

    const curDoc = docRef.current;
    const elRect = chosenEl.getBoundingClientRect();

    if (chosenKey.startsWith("overlay:")) {
      const id = chosenKey.slice("overlay:".length);
      const ov = curDoc.overlays.find((o) => o.id === id);
      if (!ov) return;
      const startNx = ov.x;
      const startNy = ov.y;
      const kfTarget = captureStickerKeyframeTarget(ov, outTimeRef.current);
      startDrag((px, py) => {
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
          const snap = guideSnap(shifted, canvasBox, safeAreaRef.current, outputCanvas);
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
      const startTopPx = ((elRect.top - canvasBox.top) / canvasBox.height) * outputCanvas.height;
      const heightPx = (elRect.height / canvasBox.height) * outputCanvas.height;
      const prevPos = ((curDoc.style[styleKey] as Record<string, unknown> | undefined)?.position ??
        {}) as { anchor?: string; offset_y?: number };
      startDrag((_px, py) => {
        const dyPx = ((py - e.clientY) / canvasBox.height) * outputCanvas.height;
        const pos = verticalPosition(startTopPx + dyPx, heightPx, outputCanvas);
        previewRef.current?.({ type: "setStyle", path: [styleKey, "position"], value: pos });
        return pos.anchor === prevPos.anchor && pos.offset_y === prevPos.offset_y;
      });
    } else if (chosenKey === "source") {
      const place = { screenRect: elRect, canvasBox, safeArea: safeAreaRef.current };
      const frame = sourceLabel.drag(e.clientX, e.clientY, place, setActiveGuides);
      startDrag(frame);
    } else if (chosenKey === "logo") {
      const logoRec = (curDoc.style.logo as Record<string, unknown> | undefined) ?? {};
      const startAnchor = typeof logoRec.anchor === "string" ? logoRec.anchor : "top-right";
      startDrag((px, py) => {
        const { nx, ny } = screenToCanvas(px, py, canvasBox);
        const nextAnchor = nearestLogoAnchor(nx, ny, outputCanvas);
        previewRef.current?.({ type: "setLogo", logo: { ...logoRec, anchor: nextAnchor } });
        return nextAnchor === startAnchor;
      });
    }
  };

  const previewNamePlace = (x: number, y: number) => {
    previewRef.current?.({ type: "setStyle", path: ["name_label", "x"], value: x });
    previewRef.current?.({ type: "setStyle", path: ["name_label", "y"], value: y });
  };

  const isStageKeySelected = (stageKey: string): boolean => {
    if (!selection) return false;
    if (stageKey === "hook" || stageKey === "source") return selection.kind === stageKey;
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

    if (stageKey === "source") {
      e.preventDefault();
      e.stopPropagation();
      sourceLabel.nudge(e.key, e.shiftKey);
      scheduleKbdCommit();
      return;
    }

    if (stageKey === "hook" || stageKey.startsWith("subtitle:")) {
      if (!isArrowY) return; // Let ArrowLeft/ArrowRight bubble to playhead shortcuts
      e.preventDefault();
      e.stopPropagation();
      const styleKey = stageKey === "hook" ? "hook" : "subtitle";
      const stepPx = Math.round((e.shiftKey ? 0.05 : 0.01) * outputCanvas.height);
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
        topPx = ((elRect.top - canvasBox.top) / canvasBox.height) * outputCanvas.height;
        heightPx = (elRect.height / canvasBox.height) * outputCanvas.height;
      } else {
        heightPx =
          canvasBox && canvasBox.height > 0 && elRect.height > 0
            ? (elRect.height / canvasBox.height) * outputCanvas.height
            : 80;
        const off = cachedPos
          ? toCanvasOffset(cachedPos.offset_y ?? 0, outputCanvas)
          : styleKey === "hook"
            ? effPreview.hook.offsetY
            : effPreview.subtitle.offsetY;
        const anchor = cachedPos ? cachedPos.anchor : docPos.anchor;
        topPx =
          anchor === "bottom"
            ? outputCanvas.height - off - heightPx
            : anchor === "middle"
              ? outputCanvas.height / 2 + off - heightPx / 2
              : off;
      }
      const nextPos = verticalPosition(topPx + dyPx, heightPx, outputCanvas);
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
      style={{ position: "relative", zIndex: 1 }}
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
          style={canvasStyle}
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
          <PictureArea top={panelScene.top} canvas={outputCanvas}>
          <div data-testid="stage-video-fx" className="editor-stage-video-fx" style={effectiveWrapStyle}>
            {showBlur ? (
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
                height={Math.round((48 * panelScene.area.height) / panelScene.area.width)}
                aria-hidden="true"
              />
            ) : null}

            {activeSegment ? (
              <video
                ref={videoRef}
                className="clip-source-video"
                style={
                  svgFilterUrl ? { ...framing.videoStyle, filter: svgFilterUrl } : framing.videoStyle
                }
                preload="metadata"
                playsInline
                {...videoProps}
              />
            ) : null}
            {activeSegment && isSplit ? (
              <PeopleSplitLayer
                videoRef={videoRef}
                people={splitPeople}
                sourceSize={playback.sourceSize}
                outputCanvas={panelScene.area}
                playing={playing}
                filter={svgFilterUrl}
              />
            ) : null}
          </div>

          {effectiveColorStyle ? (
            <div data-testid="stage-fx-color" className="editor-stage-fx-color" style={effectiveColorStyle} aria-hidden="true" />
          ) : null}
          <EffectFxLayer preview={previewFx} activeGlitch={activeGlitch} reducedMotion={reducedMotion} />
          </PictureArea>
          {panelScene.panel ? <TitlePanelLayer layout={panelScene.panel} panel={panelScene.panelStyle} markRanges={panelScene.markRanges} canvas={outputCanvas} /> : null}
          <NameLabelLayer
            spans={panelScene.spans} time={outTime} style={panelScene.nameLabelStyle} minY={panelScene.corners.firstNameMinY} canvas={outputCanvas}
            selected={selection?.kind === "nameLabel" && !previewVisible} interactive={!locked && !trimPending}
            onSelect={() => onSelect({ kind: "nameLabel" })}
            onDrag={(x, y, done) => {
              previewNamePlace(x, y);
              if (done) commitRef.current?.();
            }}
            onDragCancel={() => cancelRef.current?.()}
            onNudge={(x, y) => {
              previewNamePlace(x, y);
              scheduleKbdCommit();
            }}
          />

          {mediaError ? (
            <div className="editor-stage-media-error" role="status">
              {mediaError}
            </div>
          ) : null}

          {!panelScene.panel && hookVisibleAt(effPreview.hook, outTime) && doc.hook_text.trim() ? (() => {
            const hookCfg = (doc.style.hook as Record<string, unknown> | undefined) ?? {};
            const hookAnim = (hookCfg.animation as { in?: string; out?: string } | undefined) ?? {};
            const hIn = hookAnim.in ?? "none";
            const hOut = hookAnim.out ?? "none";
            const hTotal =
              typeof effPreview.hook.durationSec === "number"
                ? effPreview.hook.durationSec
                : duration;
            const wrappedHook = wrapText(doc.hook_text, hookMaxWidth(effPreview.hook.assSize, outputCanvas));
            const hookBoxRects = effPreview.hook.box.enabled
              ? centeredBoxRects(
                  wrappedHook.split("\n"),
                  effPreview.hook.fontFamily,
                  effPreview.hook.assSize,
                  outputCanvas.width / 2,
                  outputCanvas.height / 2,
                  effPreview.hook.box,
                  effPreview.hook.box.width,
                  outputCanvas,
                )
              : [];
            const hookBoxSvg = hookBoxRects.length > 0 ? <TextBoxLayer rects={hookBoxRects} box={effPreview.hook.box} local /> : undefined;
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
                  ...hookTextStyle(effPreview.hook, effPreview.hook.fontFamily, outputCanvas),
                }}
                onKeyDown={(e) => handleElementKeyDown(e, "hook")}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  startInlineEdit({ kind: "hook", original: doc.hook_text });
                }}
              >
                {editing?.kind === "hook" ? (
                  <>
                    {hookBoxSvg}
                    {renderInlineTextarea()}
                  </>
                ) : (
                  <AnimatedTextOverlay
                    text={wrappedHook}
                    marks={titleMarks(doc.hook_text, doc.hook_marks, effPreview.hook.markColor, titleLanguage(doc, ctx))}
                    charCount={typedCharCount(wrappedHook)}
                    inType={hIn}
                    outType={hOut}
                    elapsed={outTime}
                    total={hTotal}
                    reducedMotion={reducedMotion}
                    innerBoxStyle={null}
                    boxLayer={hookBoxSvg}
                    effects={toTextEffectStyle(effPreview.hook)}
                  />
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
            const fullSubLine =
              currentLineId !== null
                ? doc.subtitles.find((l) => l.id === currentLineId) ?? null
                : null;
            const subAssSize = typeof subCfg.size === "number" ? subCfg.size : 104;
            const subLangMode =
              subCfg.language_mode === "bilingual" || subCfg.language_mode === "original"
                ? subCfg.language_mode
                : "target";
            const subLang = fullSubLine ? lineCaptionLanguage(fullSubLine, doc.style, ctx) : null;
            const look = fullSubLine
              ? resolveCaptionLook(
                  effPreview, fullSubLine, keywordsBefore(doc.subtitles, fullSubLine.id, subLangMode), subLangMode,
                )
              : null;
            const isAnimatedSub = (look?.animation ?? effPreview.subtitle.animation).mode !== "none";
            const subBoxInfo = fullSubLine && look
              ? resolveStageSubtitleBox(fullSubLine, look, subLangMode, subLang, outputCanvas)
              : null;
            return (
              <>
                {subBoxInfo ? (
                  <TextBoxLayer
                    rects={subBoxInfo.rects}
                    box={effPreview.subtitle.box}
                    className="editor-box-layer-sub"
                  />
                ) : null}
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
                    ...(subBoxInfo
                      ? { top: `${subBoxInfo.topPct}%`, bottom: "auto", left: "0%", right: "0%" }
                      : {
                          ...anchorPositionStyle(effPreview.subtitle.anchor, effPreview.subtitle.offsetPct),
                          left: `${subtitleMarginPct(outputCanvas)}%`,
                          right: `${subtitleMarginPct(outputCanvas)}%`,
                          textWrap: isAnimatedSub ? undefined : "balance",
                        }),
                    ...subtitleTextStyle(look?.preview ?? effPreview, outputCanvas),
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
                  ) : fullSubLine && look ? (
                    <StageCaption
                      line={fullSubLine}
                      clipAnimation={effPreview.subtitle.animation}
                      outTime={outTime}
                      style={{
                        fontFamily: effPreview.fontFamily,
                        size: subAssSize,
                        color: look.preview.subtitle.color,
                        highlightColor:
                          typeof subCfg.highlight_color === "string"
                            ? subCfg.highlight_color
                            : "#FFE14D",
                        mode: effPreview.subtitle.mode,
                        uppercase: effPreview.subtitle.uppercase,
                        languageMode: subLangMode,
                      }}
                      language={subLang}
                      reducedMotion={reducedMotion}
                      boxed={subBoxInfo !== null}
                      emphasis={look.emphasis}
                      keyword={look.keyword}
                      effects={toTextEffectStyle(effPreview.subtitle)}
                    />
                  ) : (
                    <TextEffects effects={toTextEffectStyle(effPreview.subtitle)} block>
                      {subtitleText}
                    </TextEffects>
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
              </>
            );
          })() : null}

          {visibleOverlays.map((o) => {
            const isSelected = selection?.kind === "overlay" && selection.id === o.id;
            const stageKey = `overlay:${o.id}`;
            if (o.type === "label") {
              if (!(o.text ?? "").trim()) return null;
              const lblAnim = (o.style?.animation as { in?: string; out?: string } | undefined) ?? {};
              const lIn = lblAnim.in ?? "none";
              const lOut = lblAnim.out ?? "none";
              const isEditingLabel = editing?.kind === "label" && editing.id === o.id;
              const lblData = labelBoxData(o, effPreview.fontFamily, ctx.language, outputCanvas);
              const lblText = lblData ? lblData.wrappedText : (o.text ?? "");
              const lblBoxSvg = lblData ? <TextBoxLayer rects={lblData.rects} box={lblData.box} local /> : undefined;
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
                    ...labelTextStyle(o, effPreview.fontFamily, effPreview.emScale, lblData !== null, outputCanvas),
                  }}
                  onKeyDown={(e) => handleElementKeyDown(e, stageKey)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startInlineEdit({ kind: "label", id: o.id, original: o.text ?? "" });
                  }}
                >
                  {isEditingLabel ? (
                    <>
                      {lblBoxSvg}
                      {renderInlineTextarea()}
                    </>
                  ) : (
                    <AnimatedTextOverlay
                      text={lblText}
                      marks={null}
                      charCount={typedCharCount(lblText)}
                      inType={lIn}
                      outType={lOut}
                      elapsed={outTime - o.start}
                      total={o.end - o.start}
                      reducedMotion={reducedMotion}
                      innerBoxStyle={null}
                      boxLayer={lblBoxSvg}
                    />
                  )}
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
                  width: `${(emoSize / outputCanvas.width) * 100}%`,
                  height: `${(emoSize / outputCanvas.height) * 100}%`,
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
                ...logoAnchorStyle(logoObj.anchor, outputCanvas, panelScene.corners.logoTop),
                width: `${(logoObj.size / outputCanvas.width) * 100}%`,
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

          <StageSourceLabel
            text={sourceLabel.text}
            style={sourceLabel.style}
            outTime={outTime}
            durationS={duration}
            interactive={{
              selected: selection?.kind === "source" && !previewVisible,
              onKeyDown: (e) => handleElementKeyDown(e, "source"),
              handles: <StageHandles onHandlePointerDown={(e, m) => handleHandlePointerDown(e, m, "source")} />,
            }}
          />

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
              style={{ top: `${outputCanvas.safeAreaPct.top}%` }}
            />
          ) : null}
          {activeGuides.includes("safe-bottom") ? (
            <div
              className="editor-stage-guide is-horizontal"
              data-guide="safe-bottom"
              aria-hidden="true"
              style={{ top: `${100 - outputCanvas.safeAreaPct.bottom}%` }}
            />
          ) : null}
          {activeGuides.includes("safe-left") ? (
            <div
              className="editor-stage-guide is-vertical"
              data-guide="safe-left"
              aria-hidden="true"
              style={{ left: `${outputCanvas.safeAreaPct.left}%` }}
            />
          ) : null}
          {activeGuides.includes("safe-right") ? (
            <div
              className="editor-stage-guide is-vertical"
              data-guide="safe-right"
              aria-hidden="true"
              style={{ left: `${100 - outputCanvas.safeAreaPct.right}%` }}
            />
          ) : null}

          {safeArea ? (
            <div
              className="editor-safe-area"
              aria-hidden="true"
              style={{
                top: `${outputCanvas.safeAreaPct.top}%`,
                bottom: `${outputCanvas.safeAreaPct.bottom}%`,
                right: `${outputCanvas.safeAreaPct.right}%`,
                left: `${outputCanvas.safeAreaPct.left}%`,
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
            area={panelScene.area}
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
          <MonitorVolume prefs={playback.prefs} onUpdate={playback.updatePrefs} />
          <button
            type="button"
            className={`editor-btn${safeArea ? " is-active" : ""}`}
            aria-pressed={safeArea}
            onClick={onToggleSafeArea}
          >
            Area aman
          </button>
          {stageActions}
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
