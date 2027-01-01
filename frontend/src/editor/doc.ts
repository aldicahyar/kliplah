import { applyAudioAction, type AudioAction } from "./audio/audioEdit";
import { audioFromClip, type ClipAudio } from "./audio/clipAudio";
import { CANVASES, canvasFor } from "./canvas";
import { applyBumperAction, type BumperAction, type Bumpers } from "./bumper/bumperDoc";
import { applyCoverAction, type CoverAction, type CoverSpec } from "./cover/coverDoc";
import {
  NEUTRAL,
  type ColorValues,
  type SegmentColor,
} from "./colorFilter";
import type {
  CaptionAnimation,
  ClipPatch,
  ClipPiece,
  ClipWithStyleOut,
  SubtitleLine,
} from "../api/clips";
import { wholeClipLayout } from "../lib/clipPreview";
import { type CaptionLanguages, readLanguageMode } from "./captionLanguage";
import { applyKeywordAction, lineLanguage, withHookText, withLineText, type KeywordAction } from "./keyword/keywordDoc";
import type { TextMark } from "./keyword/textMarks";
import {
  LAYOUT_PARAM_RANGES,
  carryTransitionsByTime,
  mergeSegmentWithNext,
  moveBoundary,
  normalizeSegmentTransition,
  parseLayoutSegments,
  setSegmentLayout,
  setSegmentParam,
  splitSegmentAt,
  splitSegmentsAtBoundaries,
  canSplitAt,
  type Layout,
  type LayoutSegment,
} from "../lib/layoutEdit";
import { applyNames, carryNames } from "../lib/nameApply";
import type { PersonName } from "../lib/nameLabel";
import { applySplitAction, type SplitAction, type TimeRange } from "../lib/splitApply";
import {
  applyStickerKeyframeAction,
  applyZoomPanPatch,
  parseZoomPanFields,
  setZoomPan,
  shiftRightSplitKeyframes,
  splitZoomPair,
  type StickerKeyframeAction,
} from "./stickerKeyframeEdit";
import { applyPresetToStyle, presetWordsPerLine } from "./stylePresets";
import { releaseEditedParts, resplitLines } from "./subtitleGroups";
import {
  isZoomMotion,
  TABLE as VIDEO_FX_TABLE,
  type SegmentTransition,
  type ZoomEffect,
  type ZoomMotion,
} from "./videoEffects";
import type { ShapeKind } from "./shapes";
import {
  MAX_SHAPES,
  MAX_STICKERS,
  MIN_OVERLAY_SEC,
  countShapes,
  countStickers,
  isShapeGroupType,
  isStickerGroupType,
  newLabel,
  newShape,
  parseOverlays,
  removeOverlay,
  updateOverlay,
  type NewInOutAnimation,
  type Overlay,
  type OverlayStyle,
  type ShapeStyle,
  type StickerSource,
} from "../lib/overlayEdit";
import {
  isNoSpaceLanguage,
  mergeWithNext,
  removeLine,
  replaceAll,
  setLineTime,
  splitLine,
  tokenizeSubtitle,
} from "../lib/subtitleEdit";

export interface TextPreset {
  id: string;
  name: string;
  style: OverlayStyle;
}

export interface EditDoc {
  aspect: string;
  pieces: ClipPiece[];
  hook_text: string;
  hook_marks: TextMark[];
  subtitles: SubtitleLine[];
  overlays: Overlay[];
  layout_segments: LayoutSegment[];
  effects: ZoomEffect[];
  audio: ClipAudio;
  source_label_on: boolean;
  source_credit_on: boolean;
  cover: CoverSpec | null;
  bumpers: Bumpers | null;
  style: Record<string, unknown>;
}

export interface DocContext {
  duration: number;
  /** Language most captions are shown in; the language of one line comes from `captionLanguages`. */
  language: string | null;
  /** Both project languages; without them every line counts as `language`. */
  captionLanguages?: CaptionLanguages;
  /** Fills in what `EditDoc.style` lacks between a reset to the project style and the next save. */
  projectStyle?: Record<string, unknown>;
  boundaries: number[];
  hasFacecam: boolean;
  autoLayout: LayoutSegment[] | null;
}

export type EditAction =
  | { type: "setAspect"; aspect: string }
  /** Without `marks`, those of the title on screen follow its words. */
  | { type: "setHookText"; text: string; marks?: TextMark[] }
  | { type: "setStyle"; path: string[]; value: unknown }
  | { type: "replaceStyle"; style: Record<string, unknown> }
  | { type: "applyStylePreset"; presetStyle: Record<string, unknown> }
  | { type: "updateLine"; id: number; text?: string; start?: number; end?: number }
  | { type: "setLineAnimation"; id: number; animation: CaptionAnimation | null }
  | { type: "moveLine"; id: number; start: number }
  | { type: "splitLine"; id: number; cursor: number }
  | { type: "splitLineAt"; id: number; t: number }
  | { type: "mergeLine"; id: number }
  | { type: "removeLine"; id: number }
  | { type: "replaceAllText"; find: string; replace: string }
  | { type: "addLabel"; t: number; preset: TextPreset; x?: number; y?: number; id?: string }
  | { type: "addShape"; shape: ShapeKind; t: number; preset?: Partial<ShapeStyle>; x?: number; y?: number; id?: string }
  | {
      type: "addSticker";
      source: StickerSource;
      t: number;
      size?: number;
      opacity?: number;
      animation?: NewInOutAnimation | null;
      x?: number;
      y?: number;
      id?: string;
    }
  | { type: "updateOverlay"; id: string; patch: Partial<Overlay> }
  | { type: "removeOverlay"; id: string }
  | { type: "duplicateOverlay"; id: string; newId?: string; start?: number }
  | { type: "splitOverlayAt"; id: string; t: number; newId?: string }
  | { type: "splitPartAt"; t: number }
  | { type: "mergePart"; index: number }
  | { type: "moveBoundary"; index: number; t: number }
  | { type: "setPartLayout"; index: number; layout: Layout }
  | { type: "setPartParam"; index: number; key: string; value: unknown }
  | { type: "setPartTimes"; index: number; start: number; end: number }
  | { type: "setClipColor"; values: ColorValues }
  | { type: "setPartColor"; index: number; color: SegmentColor }
  | { type: "applyPartColorToClip"; index: number }
  | { type: "wholeClipLayout"; kind: "full" | "face" }
  | { type: "restoreAutoLayout" }
  | { type: "addZoom"; t: number; motion: ZoomMotion; id?: string }
  | { type: "updateZoom"; id: string; patch: Partial<Pick<ZoomEffect, "scale" | "x" | "y" | "motion" | "end_x" | "end_y">> }
  | { type: "setZoomPan"; id: string; on: boolean }
  | StickerKeyframeAction
  | { type: "setZoomTimes"; id: string; start: number; end: number }
  | { type: "removeEffect"; id: string }
  | { type: "duplicateZoom"; id: string; newId?: string }
  | { type: "splitZoomAt"; id: string; t: number; newId?: string }
  | { type: "setTransition"; index: number; transition: SegmentTransition | null }
  | { type: "applyTransitionToAll"; transition: SegmentTransition | null }
  | { type: "setLogo"; logo: Record<string, unknown> | null }
  | { type: "setSourceOption"; key: "source_label_on" | "source_credit_on"; on: boolean }
  | { type: "setSourceLabel"; patch: Record<string, unknown> }
  | AudioAction
  | CoverAction
  | BumperAction
  | KeywordAction
  | SplitAction
  | { type: "applyNames"; ranges: TimeRange[]; names: PersonName[] }
  | { type: "replaceDoc"; doc: EditDoc };

export function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function clamp01(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
}

function makeOverlayId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepEqual(objA[key], objB[key])) return false;
  }
  return true;
}

function setAtPath(
  obj: Record<string, unknown>,
  path: string[],
  value: unknown,
): Record<string, unknown> {
  if (path.length === 0) return obj;
  const [head, ...rest] = path;
  if (rest.length === 0) {
    if (deepEqual(obj[head], value)) return obj;
    return { ...obj, [head]: value };
  }
  const currentChild = obj[head];
  const childObj =
    currentChild && typeof currentChild === "object" && !Array.isArray(currentChild)
      ? (currentChild as Record<string, unknown>)
      : {};
  const nextChild = setAtPath(childObj, rest, value);
  if (nextChild === currentChild) return obj;
  return { ...obj, [head]: nextChild };
}

function lineTextLanguage(doc: EditDoc, id: number, ctx: DocContext): string | null {
  return lineLanguage(doc.subtitles.find((l) => l.id === id), ctx);
}

function cursorBeforeToken(text: string, tokenIndex: number, language: string | null): number {
  if (tokenIndex <= 0) return 0;
  if (isNoSpaceLanguage(language)) {
    let seen = 0;
    for (let i = 0; i < text.length; i += 1) {
      if (!/\s/.test(text[i])) {
        if (seen === tokenIndex) return i;
        seen += 1;
      }
    }
    return text.length;
  }
  const re = /\S+/g;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (count === tokenIndex) return match.index;
    count += 1;
  }
  return text.length;
}

function splitLineAtTime(
  lines: SubtitleLine[],
  id: number,
  t: number,
  nextId: number,
  language: string | null,
): SubtitleLine[] {
  const line = lines.find((l) => l.id === id);
  if (!line) return lines;
  const tokens = tokenizeSubtitle(line.text, language);
  if (tokens.length < 2) return lines;

  const words = line.words ?? [];
  const wordsValid =
    words.length > 0 && words.length === tokens.length && !words.some((w) => w.approx);

  let splitTokenIdx = 1;
  if (wordsValid) {
    let bestDist = Infinity;
    for (let i = 1; i < words.length; i += 1) {
      const dist = Math.abs(words[i].start - t);
      if (dist < bestDist) {
        bestDist = dist;
        splitTokenIdx = i;
      }
    }
  } else {
    const span = Math.max(0.001, line.end - line.start);
    const ratio = Math.max(0, Math.min(1, (t - line.start) / span));
    splitTokenIdx = Math.max(1, Math.min(tokens.length - 1, Math.round(ratio * tokens.length)));
  }

  const cursor = cursorBeforeToken(line.text, splitTokenIdx, language);
  return splitLine(lines, id, cursor, nextId, language);
}

function clampRange(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function makeEffectId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `z-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function parseEffects(raw: unknown): ZoomEffect[] {
  if (!Array.isArray(raw)) return [];
  const { scale_min, scale_max, default_scale, min_len } = VIDEO_FX_TABLE.zoom;
  const out: ZoomEffect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const start = typeof obj.start === "number" && Number.isFinite(obj.start) ? r3(obj.start) : NaN;
    const end = typeof obj.end === "number" && Number.isFinite(obj.end) ? r3(obj.end) : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < min_len - 1e-6) continue;
    const motionRaw: ZoomMotion =
      typeof obj.motion === "string" && isZoomMotion(obj.motion) ? obj.motion : "smooth";
    const scaleRaw = typeof obj.scale === "number" && Number.isFinite(obj.scale) ? obj.scale : default_scale;
    const xRaw = typeof obj.x === "number" && Number.isFinite(obj.x) ? obj.x : 0.5;
    const yRaw = typeof obj.y === "number" && Number.isFinite(obj.y) ? obj.y : 0.5;
    const id = typeof obj.id === "string" && obj.id ? obj.id : makeEffectId();
    out.push({
      id,
      type: "zoom",
      start: Math.max(0, start),
      end,
      scale: r3(clampRange(scaleRaw, scale_min, scale_max)),
      motion: motionRaw,
      x: clamp01(xRaw),
      y: clamp01(yRaw),
      ...parseZoomPanFields(obj),
    });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

function inferDocDuration(doc: EditDoc): number {
  if (doc.layout_segments.length > 0) {
    return doc.layout_segments.reduce((m, s) => Math.max(m, s.end), 0);
  }
  return doc.pieces.reduce((acc, p) => acc + Math.max(0, p.end - p.start), 0);
}

export function zoomAddability(
  doc: EditDoc,
  t: number,
  duration?: number,
): { ok: true; start: number; end: number } | { ok: false; reason: "inside" | "noRoom" | "cap" } {
  const { max_per_clip, min_len, default_len } = VIDEO_FX_TABLE.zoom;
  const dur = duration ?? inferDocDuration(doc);
  if (doc.effects.some((e) => t >= e.start - 1e-6 && t < e.end - 1e-6)) {
    return { ok: false, reason: "inside" };
  }
  if (doc.effects.length >= max_per_clip) {
    return { ok: false, reason: "cap" };
  }
  const start = r3(Math.max(0, t));
  const next = doc.effects.find((e) => e.start > start - 1e-6);
  const limitEnd = Math.min(dur, next ? next.start : dur);
  const end = r3(Math.min(limitEnd, start + default_len));
  if (end - start < min_len - 1e-6) {
    return { ok: false, reason: "noRoom" };
  }
  return { ok: true, start, end };
}

export function nearestJoinIndex(segments: LayoutSegment[], t: number): number | null {
  if (segments.length < 2) return null;
  let bestIdx = 1;
  let bestDist = Math.abs(segments[1].start - t);
  for (let i = 2; i < segments.length; i += 1) {
    const dist = Math.abs(segments[i].start - t);
    if (dist < bestDist - 1e-9) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function normalizeSegmentsForDiff(segs: LayoutSegment[]): LayoutSegment[] {
  return segs.map((s, i) => {
    const copy: LayoutSegment = { ...s };
    if (i === 0 || copy.transition == null) {
      delete copy.transition;
    }
    return copy;
  });
}

function serializeSegmentsForPatch(segs: LayoutSegment[]): LayoutSegment[] {
  return segs.map((s, i) => {
    const copy: LayoutSegment = { ...s };
    if (i === 0) {
      delete copy.transition;
    } else {
      copy.transition = s.transition ?? null;
    }
    return copy;
  });
}

export function docFromClip(clip: ClipWithStyleOut): EditDoc {
  const pieces: ClipPiece[] = (clip.pieces ?? []).map((raw) => {
    const rec = raw as Record<string, unknown>;
    const start =
      typeof rec.start === "number"
        ? rec.start
        : typeof rec.start_sec === "number"
          ? rec.start_sec
          : 0;
    const end =
      typeof rec.end === "number"
        ? rec.end
        : typeof rec.end_sec === "number"
          ? rec.end_sec
          : 0;
    const project_id =
      typeof rec.project_id === "string" && rec.project_id
        ? rec.project_id
        : (clip.project_id ?? "");
    return { ...rec, project_id, start, end };
  });

  const subtitles: SubtitleLine[] = (clip.subtitles ?? []).map((raw) => {
    const line = raw as unknown as SubtitleLine;
    return {
      ...line,
      words: Array.isArray(line.words) ? line.words.map((w) => ({ ...w })) : undefined,
    };
  });

  return {
    aspect: canvasFor(clip.aspect).id,
    pieces,
    hook_text: clip.hook_text ?? "",
    hook_marks: clip.hook_marks,
    subtitles,
    overlays: parseOverlays(clip.overlays ?? []),
    layout_segments: parseLayoutSegments(clip.layout_segments ?? []),
    effects: parseEffects(clip.effects ?? []),
    audio: audioFromClip(clip.audio),
    source_label_on: clip.source_label_on,
    source_credit_on: clip.source_credit_on,
    cover: clip.cover,
    bumpers: clip.bumpers,
    style: deepClone(clip.effective_style ?? {}),
  };
}

const LINE_EDIT_ACTIONS: ReadonlySet<EditAction["type"]> = new Set([
  "updateLine",
  "moveLine",
  "splitLine",
  "splitLineAt",
  "mergeLine",
  "replaceAllText",
]);

export function reduceDoc(doc: EditDoc, action: EditAction, ctx: DocContext): EditDoc {
  const next = applyAction(doc, action, ctx);
  if (next.subtitles === doc.subtitles || !LINE_EDIT_ACTIONS.has(action.type)) return next;
  return { ...next, subtitles: releaseEditedParts(doc.subtitles, next.subtitles) };
}

function applyAction(doc: EditDoc, action: EditAction, ctx: DocContext): EditDoc {
  switch (action.type) {
    case "setAspect": {
      if (!CANVASES.some((c) => c.id === action.aspect)) return doc;
      if (action.aspect === doc.aspect) return doc;
      return { ...doc, aspect: action.aspect };
    }
    case "setHookText": {
      if (action.text === doc.hook_text) return doc;
      return withHookText(doc, action.text, ctx, action.marks);
    }
    case "setStyle": {
      const nextStyle = setAtPath(doc.style, action.path, action.value);
      if (nextStyle === doc.style) return doc;
      return { ...doc, style: nextStyle };
    }
    case "replaceStyle": {
      if (deepEqual(doc.style, action.style)) return doc;
      return { ...doc, style: deepClone(action.style) };
    }
    case "applyStylePreset": {
      const style = applyPresetToStyle(doc.style, action.presetStyle);
      const maxWords = presetWordsPerLine(action.presetStyle);
      const subtitles =
        maxWords === null
          ? doc.subtitles
          : resplitLines(doc.subtitles, maxWords, {
              languageOf: (line) => lineTextLanguage(doc, line.id, ctx),
              languageMode: readLanguageMode(applyPresetToStyle(ctx.projectStyle ?? {}, style)),
            });
      if (subtitles === doc.subtitles && deepEqual(doc.style, style)) return doc;
      return { ...doc, style, subtitles };
    }
    case "updateLine": {
      const idx = doc.subtitles.findIndex((l) => l.id === action.id);
      if (idx === -1) return doc;
      if (
        action.start !== undefined &&
        action.end !== undefined &&
        action.start >= action.end
      ) {
        return doc;
      }
      if (action.text !== undefined && action.text.trim() === "") {
        return doc;
      }
      let nextLines = doc.subtitles;
      if (action.start !== undefined) {
        nextLines = setLineTime(nextLines, action.id, "start", action.start, ctx.duration);
      }
      if (action.end !== undefined) {
        nextLines = setLineTime(nextLines, action.id, "end", action.end, ctx.duration);
      }
      const { text } = action;
      if (text !== undefined && text !== nextLines[idx].text) {
        nextLines = nextLines.map((l, i) => (i === idx ? withLineText(l, text, ctx) : l));
      }
      if (deepEqual(nextLines[idx], doc.subtitles[idx])) return doc;
      return { ...doc, subtitles: nextLines };
    }
    case "setLineAnimation": {
      const idx = doc.subtitles.findIndex((l) => l.id === action.id);
      if (idx === -1) return doc;
      const cur = doc.subtitles[idx];
      const next = { ...cur };
      if (action.animation === null) {
        if (!("animation" in cur) || cur.animation == null) return doc;
        delete next.animation;
      } else {
        if (deepEqual(cur.animation, action.animation)) return doc;
        next.animation = action.animation;
      }
      const subtitles = doc.subtitles.slice();
      subtitles[idx] = next;
      return { ...doc, subtitles };
    }
    case "moveLine": {
      const idx = doc.subtitles.findIndex((l) => l.id === action.id);
      if (idx === -1) return doc;
      const line = doc.subtitles[idx];
      const len = r3(line.end - line.start);
      const minBound = idx > 0 ? doc.subtitles[idx - 1].end : 0;
      const maxBound =
        idx < doc.subtitles.length - 1
          ? doc.subtitles[idx + 1].start
          : Math.max(0, ctx.duration);
      const maxStart = r3(maxBound - len);
      if (maxStart < minBound) return doc;
      const nextStart = r3(Math.max(minBound, Math.min(action.start, maxStart)));
      const nextEnd = r3(nextStart + len);
      const delta = r3(nextStart - line.start);
      if (delta === 0 && nextEnd === line.end) return doc;
      const nextWords = line.words?.map((w) => ({
        ...w,
        start: r3(w.start + delta),
        end: r3(w.end + delta),
      }));
      const nextLine: SubtitleLine = {
        ...line,
        start: nextStart,
        end: nextEnd,
        ...(nextWords !== undefined ? { words: nextWords } : {}),
      };
      return {
        ...doc,
        subtitles: doc.subtitles.map((l, i) => (i === idx ? nextLine : l)),
      };
    }
    case "splitLine": {
      const nextId = doc.subtitles.reduce((m, l) => Math.max(m, l.id), 0) + 1;
      const nextLines = splitLine(
        doc.subtitles,
        action.id,
        action.cursor,
        nextId,
        lineTextLanguage(doc, action.id, ctx),
      );
      if (nextLines === doc.subtitles) return doc;
      return { ...doc, subtitles: nextLines };
    }
    case "splitLineAt": {
      const nextId = doc.subtitles.reduce((m, l) => Math.max(m, l.id), 0) + 1;
      const nextLines = splitLineAtTime(
        doc.subtitles,
        action.id,
        action.t,
        nextId,
        lineTextLanguage(doc, action.id, ctx),
      );
      if (nextLines === doc.subtitles) return doc;
      return { ...doc, subtitles: nextLines };
    }
    case "mergeLine": {
      const nextLines = mergeWithNext(
        doc.subtitles,
        action.id,
        lineTextLanguage(doc, action.id, ctx),
        lineLanguage(doc.subtitles[doc.subtitles.findIndex((l) => l.id === action.id) + 1], ctx),
      );
      if (nextLines === doc.subtitles) return doc;
      return { ...doc, subtitles: nextLines };
    }
    case "removeLine": {
      if (!doc.subtitles.some((l) => l.id === action.id)) return doc;
      const { lines } = removeLine(doc.subtitles, action.id);
      return { ...doc, subtitles: lines };
    }
    case "replaceAllText": {
      const { lines, changed } = replaceAll(doc.subtitles, action.find, action.replace, (line) =>
        lineLanguage(line, ctx),
      );
      if (changed === 0) return doc;
      return { ...doc, subtitles: lines };
    }
    case "addLabel": {
      const base = newLabel(action.t, ctx.duration);
      const label: Overlay = {
        ...base,
        ...(action.id ? { id: action.id } : {}),
        x: action.x !== undefined ? clamp01(action.x) : base.x,
        y: action.y !== undefined ? clamp01(action.y) : base.y,
        style: deepClone(action.preset.style),
      };
      return { ...doc, overlays: [...doc.overlays, label] };
    }
    case "addShape": {
      if (countShapes(doc.overlays) >= MAX_SHAPES) return doc;
      const base = newShape(action.shape, action.t, ctx.duration, action.preset);
      const shape: Overlay = {
        ...base,
        ...(action.id ? { id: action.id } : {}),
        x: action.x !== undefined ? clamp01(action.x) : base.x,
        y: action.y !== undefined ? clamp01(action.y) : base.y,
      };
      return { ...doc, overlays: [...doc.overlays, shape] };
    }
    case "addSticker": {
      if (countStickers(doc.overlays) >= MAX_STICKERS) return doc;
      const maxDur = Math.max(MIN_OVERLAY_SEC, ctx.duration);
      const start = r3(Math.max(0, Math.min(action.t, Math.max(0, maxDur - MIN_OVERLAY_SEC))));
      const end = r3(Math.min(start + 3, maxDur));
      const size = Math.max(24, Math.min(1080, Math.round(action.size ?? 160)));
      const opacity = Math.max(0, Math.min(1, action.opacity ?? 1));
      const sticker: Overlay = {
        id: action.id ?? makeOverlayId(),
        type: "sticker",
        start,
        end,
        x: action.x !== undefined ? clamp01(action.x) : 0.5,
        y: action.y !== undefined ? clamp01(action.y) : 0.5,
        rotation: 0,
        source: deepClone(action.source),
        style: {
          size,
          opacity,
          animation: action.animation ? deepClone(action.animation) : null,
        } as unknown as OverlayStyle,
      };
      return { ...doc, overlays: [...doc.overlays, sticker] };
    }
    case "updateOverlay": {
      const idx = doc.overlays.findIndex((o) => o.id === action.id);
      if (idx === -1) return doc;
      const nextOverlays = updateOverlay(
        doc.overlays,
        action.id,
        action.patch,
        ctx.duration,
      );
      if (deepEqual(nextOverlays[idx], doc.overlays[idx])) return doc;
      return { ...doc, overlays: nextOverlays };
    }
    case "removeOverlay": {
      const { overlays, removed } = removeOverlay(doc.overlays, action.id);
      if (!removed) return doc;
      return { ...doc, overlays };
    }
    case "duplicateOverlay": {
      const idx = doc.overlays.findIndex((o) => o.id === action.id);
      if (idx === -1) return doc;
      const orig = doc.overlays[idx];
      if (isStickerGroupType(orig.type) && countStickers(doc.overlays) >= MAX_STICKERS) {
        return doc;
      }
      if (isShapeGroupType(orig.type) && countShapes(doc.overlays) >= MAX_SHAPES) {
        return doc;
      }
      let nextStart = orig.start;
      let nextEnd = orig.end;
      if (action.start !== undefined) {
        const len = Math.max(MIN_OVERLAY_SEC, r3(orig.end - orig.start));
        const maxStart = Math.max(0, r3(ctx.duration - len));
        nextStart = r3(Math.max(0, Math.min(action.start, maxStart)));
        nextEnd = r3(Math.min(ctx.duration, nextStart + len));
      }
      const copy: Overlay = {
        ...deepClone(orig),
        id: action.newId ?? makeOverlayId(),
        start: nextStart,
        end: nextEnd,
      };
      const nextOverlays = [
        ...doc.overlays.slice(0, idx + 1),
        copy,
        ...doc.overlays.slice(idx + 1),
      ];
      return { ...doc, overlays: nextOverlays };
    }
    case "splitOverlayAt": {
      const idx = doc.overlays.findIndex((o) => o.id === action.id);
      if (idx === -1) return doc;
      const item = doc.overlays[idx];
      if (isStickerGroupType(item.type) && countStickers(doc.overlays) >= MAX_STICKERS) {
        return doc;
      }
      if (isShapeGroupType(item.type) && countShapes(doc.overlays) >= MAX_SHAPES) {
        return doc;
      }
      const splitT = r3(action.t);
      if (splitT - item.start < MIN_OVERLAY_SEC || item.end - splitT < MIN_OVERLAY_SEC) {
        return doc;
      }
      const left: Overlay = { ...item, end: splitT };
      const right: Overlay = shiftRightSplitKeyframes(
        {
          ...deepClone(item),
          id: action.newId ?? makeOverlayId(),
          start: splitT,
        },
        item.start,
        splitT,
      );
      const nextOverlays = [
        ...doc.overlays.slice(0, idx),
        left,
        right,
        ...doc.overlays.slice(idx + 1),
      ];
      return { ...doc, overlays: nextOverlays };
    }
    case "splitPartAt": {
      if (!canSplitAt(doc.layout_segments, action.t, ctx.boundaries)) return doc;
      const nextSegs = splitSegmentAt(doc.layout_segments, action.t);
      if (nextSegs === doc.layout_segments) return doc;
      return { ...doc, layout_segments: nextSegs };
    }
    case "mergePart": {
      const nextSegs = mergeSegmentWithNext(doc.layout_segments, action.index);
      if (nextSegs === doc.layout_segments) return doc;
      return { ...doc, layout_segments: nextSegs };
    }
    case "moveBoundary": {
      const nextSegs = moveBoundary(
        doc.layout_segments,
        action.index,
        action.t,
        ctx.boundaries,
      );
      if (nextSegs === doc.layout_segments) return doc;
      return { ...doc, layout_segments: nextSegs };
    }
    case "setPartLayout": {
      if (action.layout === "stack" || action.layout === "people_split") return doc;
      if (!(action.layout in LAYOUT_PARAM_RANGES)) return doc;
      const seg = doc.layout_segments[action.index];
      if (!seg || seg.layout === action.layout) return doc;
      const updated = setSegmentLayout(seg, action.layout);
      const nextSegs = doc.layout_segments.map((s, i) =>
        i === action.index ? updated : s,
      );
      return { ...doc, layout_segments: nextSegs };
    }
    case "applyPeopleSplit":
    case "setSplitPerson":
    case "moveSplitPerson": {
      const nextSegs = applySplitAction(doc.layout_segments, action);
      return nextSegs === doc.layout_segments ? doc : { ...doc, layout_segments: nextSegs };
    }
    case "applyNames": {
      const nextSegs = applyNames(doc.layout_segments, action.ranges, action.names);
      return nextSegs === doc.layout_segments ? doc : { ...doc, layout_segments: nextSegs };
    }
    case "setPartParam": {
      const seg = doc.layout_segments[action.index];
      if (!seg) return doc;
      const ranges = LAYOUT_PARAM_RANGES[seg.layout];
      const isKnown =
        (ranges && Object.prototype.hasOwnProperty.call(ranges, action.key)) ||
        (seg.layout === "fit_solid" && action.key === "color");
      if (!isKnown) return doc;
      const updated = setSegmentParam(seg, action.key, action.value);
      if (deepEqual(updated.params, seg.params)) return doc;
      const nextSegs = doc.layout_segments.map((s, i) =>
        i === action.index ? updated : s,
      );
      return { ...doc, layout_segments: nextSegs };
    }
    case "setPartTimes": {
      const seg = doc.layout_segments[action.index];
      if (!seg) return doc;
      let nextSegs = doc.layout_segments;
      if (action.start !== seg.start && action.index > 0) {
        nextSegs = moveBoundary(nextSegs, action.index - 1, action.start, ctx.boundaries);
      }
      if (action.end !== seg.end && action.index < nextSegs.length - 1) {
        nextSegs = moveBoundary(nextSegs, action.index, action.end, ctx.boundaries);
      }
      if (nextSegs === doc.layout_segments) return doc;
      return { ...doc, layout_segments: nextSegs };
    }
    case "wholeClipLayout": {
      const baseSegs = wholeClipLayout(
        action.kind,
        doc.layout_segments,
        ctx.duration,
      ) as LayoutSegment[];
      const splitSegs = splitSegmentsAtBoundaries(baseSegs, ctx.boundaries);
      const namedSegs = carryNames(doc.layout_segments, splitSegs);
      const nextSegs = carryTransitionsByTime(doc.layout_segments, namedSegs);
      if (deepEqual(normalizeSegmentsForDiff(nextSegs), normalizeSegmentsForDiff(doc.layout_segments))) {
        return doc;
      }
      return { ...doc, layout_segments: nextSegs };
    }
    case "restoreAutoLayout": {
      if (!ctx.autoLayout || ctx.autoLayout.length === 0) return doc;
      const stripped = parseLayoutSegments(ctx.autoLayout).map((s) => {
        const copy = { ...s };
        delete copy.color;
        delete copy.transition;
        return copy;
      });
      const namedSegs = carryNames(doc.layout_segments, stripped);
      const nextSegs = carryTransitionsByTime(doc.layout_segments, namedSegs);
      if (deepEqual(normalizeSegmentsForDiff(nextSegs), normalizeSegmentsForDiff(doc.layout_segments))) {
        return doc;
      }
      return { ...doc, layout_segments: nextSegs };
    }
    case "setClipColor": {
      const nextValues: ColorValues = {
        brightness: action.values.brightness,
        contrast: action.values.contrast,
        saturation: action.values.saturation,
        temperature: action.values.temperature,
      };
      const nextStyle = setAtPath(doc.style, ["color_filter"], nextValues);
      if (nextStyle === doc.style) return doc;
      return { ...doc, style: nextStyle };
    }
    case "setPartColor": {
      const seg = doc.layout_segments[action.index];
      if (!seg) return doc;
      let nextSeg: LayoutSegment;
      if (action.color === null) {
        if (!("color" in seg) || seg.color == null) return doc;
        nextSeg = { ...seg };
        delete nextSeg.color;
      } else {
        const nextColor: SegmentColor =
          action.color.mode === "none"
            ? { mode: "none" }
            : {
                mode: "custom",
                brightness: action.color.brightness,
                contrast: action.color.contrast,
                saturation: action.color.saturation,
                temperature: action.color.temperature,
              };
        if (deepEqual(seg.color, nextColor)) return doc;
        nextSeg = { ...seg, color: nextColor };
      }
      const nextSegs = doc.layout_segments.map((s, i) =>
        i === action.index ? nextSeg : s,
      );
      return { ...doc, layout_segments: nextSegs };
    }
    case "applyPartColorToClip": {
      const seg = doc.layout_segments[action.index];
      if (!seg || !seg.color) return doc;
      const nextValues: ColorValues =
        seg.color.mode === "none"
          ? { ...NEUTRAL }
          : {
              brightness: seg.color.brightness,
              contrast: seg.color.contrast,
              saturation: seg.color.saturation,
              temperature: seg.color.temperature,
            };
      const nextStyle = setAtPath(doc.style, ["color_filter"], nextValues);
      const nextSegs = doc.layout_segments.map((s) => {
        if (!("color" in s)) return s;
        const copy = { ...s };
        delete copy.color;
        return copy;
      });
      return { ...doc, style: nextStyle, layout_segments: nextSegs };
    }
    case "addZoom": {
      const avail = zoomAddability(doc, action.t, ctx.duration);
      if (!avail.ok) return doc;
      const newItem: ZoomEffect = {
        id: action.id ?? makeEffectId(),
        type: "zoom",
        start: avail.start,
        end: avail.end,
        scale: VIDEO_FX_TABLE.zoom.default_scale,
        motion: action.motion,
        x: 0.5,
        y: 0.5,
      };
      const nextEffects = [...doc.effects, newItem].sort((a, b) => a.start - b.start);
      return { ...doc, effects: nextEffects };
    }
    case "updateZoom": {
      const idx = doc.effects.findIndex((e) => e.id === action.id);
      if (idx === -1) return doc;
      const cur = doc.effects[idx];
      const { scale_min, scale_max } = VIDEO_FX_TABLE.zoom;
      const nextMotion =
        action.patch.motion && isZoomMotion(action.patch.motion)
          ? action.patch.motion
          : cur.motion;
      const nextScale =
        typeof action.patch.scale === "number" && Number.isFinite(action.patch.scale)
          ? r3(clampRange(action.patch.scale, scale_min, scale_max))
          : cur.scale;
      const nextX =
        typeof action.patch.x === "number" && Number.isFinite(action.patch.x)
          ? clamp01(action.patch.x)
          : cur.x;
      const nextY =
        typeof action.patch.y === "number" && Number.isFinite(action.patch.y)
          ? clamp01(action.patch.y)
          : cur.y;
      const updated: ZoomEffect = {
        ...cur,
        motion: nextMotion,
        scale: nextScale,
        x: nextX,
        y: nextY,
        ...applyZoomPanPatch(cur, action.patch),
      };
      if (deepEqual(updated, cur)) return doc;
      return {
        ...doc,
        effects: doc.effects.map((e, i) => (i === idx ? updated : e)),
      };
    }
    case "setZoomTimes": {
      const idx = doc.effects.findIndex((e) => e.id === action.id);
      if (idx === -1) return doc;
      const cur = doc.effects[idx];
      const minLen = VIDEO_FX_TABLE.zoom.min_len;
      const minStart = idx > 0 ? doc.effects[idx - 1].end : 0;
      const maxEnd = idx < doc.effects.length - 1 ? doc.effects[idx + 1].start : ctx.duration;
      if (maxEnd - minStart < minLen - 1e-6) return doc;

      let nextStart: number;
      let nextEnd: number;
      if (Math.abs(action.end - cur.end) < 1e-6 && Math.abs(action.start - cur.start) >= 1e-6) {
        nextEnd = Math.min(maxEnd, cur.end);
        nextStart = r3(clampRange(action.start, minStart, nextEnd - minLen));
      } else if (Math.abs(action.start - cur.start) < 1e-6 && Math.abs(action.end - cur.end) >= 1e-6) {
        nextStart = Math.max(minStart, cur.start);
        nextEnd = r3(clampRange(action.end, nextStart + minLen, maxEnd));
      } else {
        nextStart = r3(clampRange(action.start, minStart, maxEnd - minLen));
        nextEnd = r3(clampRange(action.end, nextStart + minLen, maxEnd));
      }
      if (nextEnd - nextStart < minLen - 1e-6) return doc;
      if (Math.abs(nextStart - cur.start) < 1e-6 && Math.abs(nextEnd - cur.end) < 1e-6) {
        return doc;
      }
      return {
        ...doc,
        effects: doc.effects.map((e, i) =>
          i === idx ? { ...cur, start: nextStart, end: nextEnd } : e,
        ),
      };
    }
    case "removeEffect": {
      const nextEffects = doc.effects.filter((e) => e.id !== action.id);
      if (nextEffects.length === doc.effects.length) return doc;
      return { ...doc, effects: nextEffects };
    }
    case "duplicateZoom": {
      const idx = doc.effects.findIndex((e) => e.id === action.id);
      if (idx === -1) return doc;
      const { max_per_clip, min_len } = VIDEO_FX_TABLE.zoom;
      if (doc.effects.length >= max_per_clip) return doc;
      const orig = doc.effects[idx];
      const len = r3(orig.end - orig.start);
      const start = orig.end;
      const maxEnd = idx < doc.effects.length - 1 ? doc.effects[idx + 1].start : ctx.duration;
      const end = r3(Math.min(maxEnd, start + len));
      if (end - start < min_len - 1e-6) return doc;
      const dup: ZoomEffect = {
        ...orig,
        id: action.newId ?? makeEffectId(),
        start,
        end,
      };
      const nextEffects = [
        ...doc.effects.slice(0, idx + 1),
        dup,
        ...doc.effects.slice(idx + 1),
      ];
      return { ...doc, effects: nextEffects };
    }
    case "splitZoomAt": {
      const idx = doc.effects.findIndex((e) => e.id === action.id);
      if (idx === -1) return doc;
      const { max_per_clip, min_len } = VIDEO_FX_TABLE.zoom;
      if (doc.effects.length >= max_per_clip) return doc;
      const orig = doc.effects[idx];
      const splitT = r3(action.t);
      if (splitT - orig.start < min_len - 1e-6 || orig.end - splitT < min_len - 1e-6) {
        return doc;
      }
      const [left, right] = splitZoomPair(orig, splitT, action.newId ?? makeEffectId());
      const nextEffects = [
        ...doc.effects.slice(0, idx),
        left,
        right,
        ...doc.effects.slice(idx + 1),
      ];
      return { ...doc, effects: nextEffects };
    }
    case "setZoomPan": {
      const idx = doc.effects.findIndex((e) => e.id === action.id);
      if (idx === -1) return doc;
      const next = setZoomPan(doc.effects[idx], action.on);
      if (next === doc.effects[idx]) return doc;
      return { ...doc, effects: doc.effects.map((e, i) => (i === idx ? next : e)) };
    }
    case "setStickerKeyframe":
    case "addStickerKeyframe":
    case "removeStickerKeyframe":
    case "moveStickerKeyframe":
    case "setStickerKeyframeEase":
    case "clearStickerKeyframes": {
      const nextOverlays = applyStickerKeyframeAction(doc.overlays, action);
      return nextOverlays === doc.overlays ? doc : { ...doc, overlays: nextOverlays };
    }
    case "setTransition": {
      if (action.index < 1 || action.index >= doc.layout_segments.length) return doc;
      const seg = doc.layout_segments[action.index];
      let nextSeg: LayoutSegment;
      if (action.transition === null) {
        if (!("transition" in seg) || seg.transition == null) return doc;
        nextSeg = { ...seg };
        delete nextSeg.transition;
      } else {
        const norm = normalizeSegmentTransition(action.transition);
        if (!norm) return doc;
        if (deepEqual(seg.transition, norm)) return doc;
        nextSeg = { ...seg, transition: norm };
      }
      const nextSegs = doc.layout_segments.map((s, i) => (i === action.index ? nextSeg : s));
      return { ...doc, layout_segments: nextSegs };
    }
    case "applyTransitionToAll": {
      if (doc.layout_segments.length < 2) return doc;
      const norm = action.transition === null ? null : normalizeSegmentTransition(action.transition);
      if (action.transition !== null && !norm) return doc;
      let changed = false;
      const nextSegs = doc.layout_segments.map((seg, i) => {
        if (i === 0) {
          if ("transition" in seg) {
            changed = true;
            const copy = { ...seg };
            delete copy.transition;
            return copy;
          }
          return seg;
        }
        if (norm === null) {
          if ("transition" in seg && seg.transition != null) {
            changed = true;
            const copy = { ...seg };
            delete copy.transition;
            return copy;
          }
          return seg;
        }
        if (deepEqual(seg.transition, norm)) return seg;
        changed = true;
        return { ...seg, transition: { ...norm } };
      });
      if (!changed) return doc;
      return { ...doc, layout_segments: nextSegs };
    }
    case "setLogo": {
      const logoValue = action.logo ? deepClone(action.logo) : null;
      const nextStyle = setAtPath(doc.style, ["logo"], logoValue);
      if (nextStyle === doc.style) return doc;
      return { ...doc, style: nextStyle };
    }
    case "setSourceOption":
      return doc[action.key] === action.on ? doc : { ...doc, [action.key]: action.on };
    case "setSourceLabel": {
      const style = applyPresetToStyle(doc.style, { source_label: action.patch });
      return deepEqual(doc.style, style) ? doc : { ...doc, style };
    }
    case "setAudioVolume":
    case "setMusic":
    case "updateMusic":
    case "setMusicAutoLevel":
    case "fitMusic":
    case "removeMusic":
    case "addSfx":
    case "updateSfx":
    case "duplicateSfx":
    case "removeSfx":
    case "replaceAutoSfx": {
      const nextAudio = applyAudioAction(doc.audio, action, ctx.duration);
      return nextAudio === doc.audio ? doc : { ...doc, audio: nextAudio };
    }
    case "setCover":
    case "setCoverBase":
    case "patchCover":
    case "patchCoverBase":
    case "patchCardCover":
    case "patchCardCoverPicture":
    case "setCardCoverPicture": {
      const cover = applyCoverAction(doc.cover, action);
      return deepEqual(doc.cover, cover) ? doc : { ...doc, cover };
    }
    case "setBumper":
    case "patchBumper":
    case "patchBumperPicture":
    case "setBumperPicture": {
      const bumpers = applyBumperAction(doc.bumpers, action);
      return deepEqual(doc.bumpers, bumpers) ? doc : { ...doc, bumpers };
    }
    case "toggleLineWord":
    case "toggleHookWord":
    case "setLineColor":
    case "clearLineColors":
    case "useAiKeywords":
      return applyKeywordAction(doc, action, ctx);
    case "suggestKeywords":
      return applyKeywordAction(action.style ? applyAction(doc, action.style, ctx) : doc, action, ctx);
    case "replaceDoc": {
      return action.doc;
    }
  }
}

export function diffDocToPatch(base: EditDoc, doc: EditDoc): ClipPatch | null {
  const patch: ClipPatch = {};
  let hasChanges = false;

  const piecesChanged = !deepEqual(base.pieces, doc.pieces);
  if (piecesChanged) {
    patch.pieces = doc.pieces;
    patch.subtitles = doc.subtitles;
    patch.overlays = doc.overlays;
    patch.effects = doc.effects;
    patch.audio = doc.audio;
    patch.layout_segments = serializeSegmentsForPatch(doc.layout_segments);
    hasChanges = true;
  } else {
    if (!deepEqual(base.subtitles, doc.subtitles)) {
      patch.subtitles = doc.subtitles;
      hasChanges = true;
    }
    if (!deepEqual(base.overlays, doc.overlays)) {
      patch.overlays = doc.overlays;
      hasChanges = true;
    }
    if (!deepEqual(base.effects, doc.effects)) {
      patch.effects = doc.effects;
      hasChanges = true;
    }
    if (!deepEqual(base.audio, doc.audio)) {
      patch.audio = doc.audio;
      hasChanges = true;
    }
    if (
      !deepEqual(
        normalizeSegmentsForDiff(base.layout_segments),
        normalizeSegmentsForDiff(doc.layout_segments),
      )
    ) {
      patch.layout_segments = serializeSegmentsForPatch(doc.layout_segments);
      hasChanges = true;
    }
  }

  if (base.aspect !== doc.aspect) {
    patch.aspect = doc.aspect;
    hasChanges = true;
  }

  for (const key of ["source_label_on", "source_credit_on"] as const) {
    if (base[key] !== doc[key]) {
      patch[key] = doc[key];
      hasChanges = true;
    }
  }

  if (!deepEqual(base.cover, doc.cover)) {
    patch.cover = doc.cover;
    hasChanges = true;
  }

  if (!deepEqual(base.bumpers, doc.bumpers)) {
    patch.bumpers = doc.bumpers;
    hasChanges = true;
  }

  if (base.hook_text !== doc.hook_text) {
    patch.hook_text = doc.hook_text;
    hasChanges = true;
  }

  // With a new title alone, the server would work the marks out again and drop the ones just made.
  const hasNewMarkedTitle = base.hook_text !== doc.hook_text && doc.hook_marks.length > 0;
  if (hasNewMarkedTitle || !deepEqual(base.hook_marks, doc.hook_marks)) {
    patch.hook_marks = doc.hook_marks;
    hasChanges = true;
  }

  if (!deepEqual(base.style, doc.style)) {
    patch.style_override = doc.style;
    hasChanges = true;
  }

  return hasChanges ? patch : null;
}

export function isSnapshotPatch(patch: ClipPatch): boolean {
  return Array.isArray(patch.pieces);
}
