import type { CaptionAnimation } from "../api/clips";
import type { TextMark } from "../editor/keyword/textMarks";
import {
  DEFAULT_CANVAS,
  captionMaxWidth,
  toCanvasOffset,
  type OutputCanvas,
} from "../editor/canvas";

export interface NormalizedPiece {
  projectId: string;
  start: number;
  end: number;
}

export interface PlaybackSegment {
  index: number;
  src: string;
  localStart: number;
  localEnd: number;
  sourceStart: number;
  sourceEnd: number;
}

export interface TranscriptSentence {
  i: number;
  start: number;
  end: number;
  text: string;
  word_range?: number[];
}

export interface ProjectTranscript {
  language: string;
  duration: number;
  sentences: TranscriptSentence[];
}

export interface HookOverlayStyle {
  enabled: boolean;
  color: string;
  outlineColor: string;
  outlineWidthPx: number;
  topPct: number;
  durationSec: number | "full";
  /** Color of the marked words; null leaves the title in one color. */
  markColor: string | null;
}

const SPAN_TOLERANCE = 0.05;

/** Normalize backend/test clip pieces (`start`/`end` or `start_sec`/`end_sec`). */
export function normalizeClipPieces(
  pieces: unknown,
  defaultProjectId: string,
): NormalizedPiece[] {
  if (!Array.isArray(pieces)) return [];
  const result: NormalizedPiece[] = [];
  for (const raw of pieces) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const start =
      typeof rec.start === "number"
        ? rec.start
        : typeof rec.start_sec === "number"
          ? rec.start_sec
          : null;
    const end =
      typeof rec.end === "number"
        ? rec.end
        : typeof rec.end_sec === "number"
          ? rec.end_sec
          : null;
    if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end)) {
      continue;
    }
    if (end <= start) continue;
    const projectId =
      typeof rec.project_id === "string" && rec.project_id.trim()
        ? rec.project_id.trim()
        : defaultProjectId;
    result.push({ projectId, start, end });
  }
  return result;
}

/** Map normalized pieces to `/api/projects/{id}/proxy` URLs and local seek windows. */
export function resolvePiecePlaybackSegments(
  pieces: NormalizedPiece[],
  projectRanges: number[][] | null | undefined,
): PlaybackSegment[] {
  const validRanges = Array.isArray(projectRanges)
    ? projectRanges.filter(
        (r) =>
          Array.isArray(r) &&
          r.length >= 2 &&
          typeof r[0] === "number" &&
          typeof r[1] === "number" &&
          r[1] > r[0],
      )
    : [];

  return pieces.map((piece, index) => {
    if (validRanges.length > 0) {
      const matchedIdx = validRanges.findIndex(
        ([rStart, rEnd]) =>
          rStart - SPAN_TOLERANCE <= piece.start && piece.end <= rEnd + SPAN_TOLERANCE,
      );
      if (matchedIdx >= 0) {
        const [rStart] = validRanges[matchedIdx];
        const localStart = Math.max(0, Number((piece.start - rStart).toFixed(3)));
        const localEnd = Math.max(localStart, Number((piece.end - rStart).toFixed(3)));
        return {
          index,
          src: `/api/projects/${piece.projectId}/proxy?range=${matchedIdx}`,
          localStart,
          localEnd,
          sourceStart: piece.start,
          sourceEnd: piece.end,
        };
      }
    }
    return {
      index,
      src: `/api/projects/${piece.projectId}/proxy`,
      localStart: piece.start,
      localEnd: piece.end,
      sourceStart: piece.start,
      sourceEnd: piece.end,
    };
  });
}

/** Return transcript sentences overlapping any piece of the clip in source order. */
export function extractClipSentences(
  transcript: { sentences?: TranscriptSentence[] } | null | undefined,
  pieces: NormalizedPiece[],
): TranscriptSentence[] {
  if (!transcript || !Array.isArray(transcript.sentences) || pieces.length === 0) {
    return [];
  }
  const seen = new Set<number>();
  const matched: TranscriptSentence[] = [];
  for (const sentence of transcript.sentences) {
    if (
      !sentence ||
      typeof sentence.start !== "number" ||
      typeof sentence.end !== "number" ||
      typeof sentence.text !== "string"
    ) {
      continue;
    }
    const overlaps = pieces.some((p) => sentence.end > p.start && sentence.start < p.end);
    if (overlaps && !seen.has(sentence.i)) {
      seen.add(sentence.i);
      matched.push(sentence);
    }
  }
  return matched;
}

/** Derive HTML/CSS hook preview styling from project style + clip style_override. */
export function resolveHookOverlayStyle(
  projectStyle: Record<string, unknown> | null | undefined,
  clipStyleOverride: Record<string, unknown> | null | undefined,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): HookOverlayStyle {
  const projHook = (projectStyle?.hook as Record<string, unknown> | undefined) ?? {};
  const clipHook = (clipStyleOverride?.hook as Record<string, unknown> | undefined) ?? {};
  const projPos = (projHook.position as Record<string, unknown> | undefined) ?? {};
  const clipPos = (clipHook.position as Record<string, unknown> | undefined) ?? {};

  const enabled =
    typeof clipHook.enabled === "boolean"
      ? clipHook.enabled
      : typeof projHook.enabled === "boolean"
        ? projHook.enabled
        : true;
  const color =
    typeof clipHook.color === "string"
      ? clipHook.color
      : typeof projHook.color === "string"
        ? projHook.color
        : "#FFFFFF";
  const outlineColor =
    typeof clipHook.outline_color === "string"
      ? clipHook.outline_color
      : typeof projHook.outline_color === "string"
        ? projHook.outline_color
        : "#000000";
  const rawOutline =
    typeof clipHook.outline_width === "number"
      ? clipHook.outline_width
      : typeof projHook.outline_width === "number"
        ? projHook.outline_width
        : 7;
  const rawOffsetY =
    typeof clipPos.offset_y === "number"
      ? clipPos.offset_y
      : typeof projPos.offset_y === "number"
        ? projPos.offset_y
        : 260;

  const topPct = Math.max(
    6,
    Math.min(35, Math.round((toCanvasOffset(rawOffsetY, outputCanvas) / outputCanvas.height) * 100)),
  );
  const outlineWidthPx = Math.max(1, Math.min(3, Math.round(rawOutline / 3.5)));
  const isValidDuration = (v: unknown): v is number | "full" =>
    v === "full" || (typeof v === "number" && Number.isFinite(v) && v > 0);
  const durationSec: number | "full" = isValidDuration(clipHook.duration)
    ? clipHook.duration
    : isValidDuration(projHook.duration)
      ? projHook.duration
      : 3;
  const markColor = "mark_color" in clipHook ? clipHook.mark_color : projHook.mark_color;

  return {
    enabled,
    color,
    markColor: typeof markColor === "string" ? markColor : null,
    outlineColor,
    outlineWidthPx,
    topPct,
    durationSec,
  };
}

/** Build a crisp 8-directional outline text-shadow approximating ASS/render outline. */
export function buildHookTextShadow(outlineColor: string, widthPx: number): string {
  if (widthPx <= 0) return "none";
  const w = Math.max(1, widthPx);
  return [
    `-${w}px -${w}px 0 ${outlineColor}`,
    `0 -${w}px 0 ${outlineColor}`,
    `${w}px -${w}px 0 ${outlineColor}`,
    `-${w}px 0 0 ${outlineColor}`,
    `${w}px 0 0 ${outlineColor}`,
    `-${w}px ${w}px 0 ${outlineColor}`,
    `0 ${w}px 0 ${outlineColor}`,
    `${w}px ${w}px 0 ${outlineColor}`,
  ].join(", ");
}

// --- V2 P-16/P-17: preview follows layout segments and shows subtitles -----------------------------------

export interface LayoutSegmentLike {
  start: number;
  end: number;
  layout: string;
  params?: Record<string, unknown>;
  piece_index?: number;
  user_override?: boolean;
}

export interface SubtitleLineLike {
  start: number;
  end: number;
  text: string;
}

export interface SubtitleOverlayStyle {
  enabled: boolean;
  color: string;
  outlineColor: string;
  outlineWidthPx: number;
  uppercase: boolean;
  /** Subtitle bottom edge, % of the output frame height from the bottom. */
  bottomPct: number;
  /** Font size as % of the output frame height. */
  fontPct: number;
}

function isSegment(v: unknown): v is LayoutSegmentLike {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return typeof r.start === "number" && typeof r.end === "number" && typeof r.layout === "string";
}

/** The layout segment covering output time `t` (the last one past the end), or null. */
export function activeLayoutAt(segments: unknown, t: number): LayoutSegmentLike | null {
  if (!Array.isArray(segments)) return null;
  const segs = segments.filter(isSegment);
  if (segs.length === 0) return null;
  return segs.find((s) => t >= s.start && t < s.end) ?? (t >= segs[segs.length - 1].end ? segs[segs.length - 1] : segs[0]);
}

export function hookVisibleAt(style: HookOverlayStyle, t: number): boolean {
  return style.enabled && (style.durationSec === "full" || t < style.durationSec);
}

/** Clip output time for the player at `currentTime` inside playback segment `index`. */
export function outputTimeAt(playback: PlaybackSegment[], index: number, currentTime: number): number {
  let offset = 0;
  for (let i = 0; i < index && i < playback.length; i += 1) {
    offset += Math.max(0, playback[i].localEnd - playback[i].localStart);
  }
  const seg = playback[index];
  if (!seg) return offset;
  const within = Math.min(Math.max(currentTime - seg.localStart, 0), seg.localEnd - seg.localStart);
  return offset + within;
}

/** Inverse of `outputTimeAt`: map clip output time `t` to playback segment `index` and `localTime`. */
export function locateOutputTime(
  playback: PlaybackSegment[],
  t: number,
): { index: number; localTime: number } {
  if (playback.length === 0) return { index: 0, localTime: 0 };
  const total = playback.reduce((sum, seg) => sum + Math.max(0, seg.localEnd - seg.localStart), 0);
  const clamped = Number.isFinite(t) ? Math.min(Math.max(t, 0), total) : 0;
  let offset = 0;
  for (let i = 0; i < playback.length; i += 1) {
    const seg = playback[i];
    const dur = Math.max(0, seg.localEnd - seg.localStart);
    if (clamped < offset + dur || i === playback.length - 1) {
      return { index: i, localTime: seg.localStart + (clamped - offset) };
    }
    offset += dur;
  }
  const last = playback[playback.length - 1];
  return { index: playback.length - 1, localTime: last.localEnd };
}

/** Text of the subtitle line on screen at output time `t`, or null. */
export function activeSubtitleAt(subtitles: unknown, t: number): string | null {
  if (!Array.isArray(subtitles)) return null;
  for (const raw of subtitles) {
    if (!raw || typeof raw !== "object") continue;
    const line = raw as Record<string, unknown>;
    if (typeof line.start !== "number" || typeof line.end !== "number" || typeof line.text !== "string") continue;
    if (t >= line.start && t < line.end) return line.text;
  }
  return null;
}

function pick<T>(clip: Record<string, unknown>, proj: Record<string, unknown>, key: string, ok: (v: unknown) => v is T, fallback: T): T {
  if (ok(clip[key])) return clip[key] as T;
  if (ok(proj[key])) return proj[key] as T;
  return fallback;
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/** Subtitle overlay look from project style + clip `style_override` (defaults match the renderer). */
export function resolveSubtitleOverlayStyle(
  projectStyle: Record<string, unknown> | null | undefined,
  clipStyleOverride: Record<string, unknown> | null | undefined,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): SubtitleOverlayStyle {
  const proj = (projectStyle?.subtitle as Record<string, unknown> | undefined) ?? {};
  const clip = (clipStyleOverride?.subtitle as Record<string, unknown> | undefined) ?? {};
  const projPos = (proj.position as Record<string, unknown> | undefined) ?? {};
  const clipPos = (clip.position as Record<string, unknown> | undefined) ?? {};
  const offsetY = toCanvasOffset(pick(clipPos, projPos, "offset_y", isNum, 420), outputCanvas);
  const size = pick(clip, proj, "size", isNum, 104);
  const outline = pick(clip, proj, "outline_width", isNum, 8);
  return {
    enabled: pick(clip, proj, "enabled", isBool, true),
    color: pick(clip, proj, "color", isStr, "#FFFFFF"),
    outlineColor: pick(clip, proj, "outline_color", isStr, "#000000"),
    outlineWidthPx: Math.max(1, Math.min(3, Math.round(outline / 3.5))),
    uppercase: pick(clip, proj, "uppercase", isBool, false),
    bottomPct: (offsetY / outputCanvas.height) * 100,
    fontPct: (size / outputCanvas.height) * 100,
  };
}

const LAYOUT_LABELS: Record<string, string> = {
  fit_blur: "Penuh + latar blur",
  fit_solid: "Penuh + latar polos",
  face_crop: "Wajah",
  people_split: "Bagi layar",
};

export function layoutLabel(layout: string | null | undefined): string {
  return (layout && LAYOUT_LABELS[layout]) || "Tata letak khusus (pratinjau disederhanakan)";
}

/** One segment over the whole clip for the review controls: "full" (fit_blur) or "face" (face_crop). */
export function wholeClipLayout(kind: "full" | "face", segments: unknown, duration: number): LayoutSegmentLike[] {
  const end = Math.round(Math.max(0, duration) * 1000) / 1000;
  if (kind === "full") {
    return [{ start: 0, end, layout: "fit_blur", params: {}, piece_index: 0, user_override: true }];
  }
  const faces = (Array.isArray(segments) ? segments.filter(isSegment) : []).filter((s) => s.layout === "face_crop");
  const longest = faces.sort((a, b) => b.end - b.start - (a.end - a.start))[0];
  const x = longest && isNum(longest.params?.x) ? (longest.params?.x as number) : 0.5;
  return [{ start: 0, end, layout: "face_crop", params: { x, zoom: 1 }, piece_index: 0, user_override: true }];
}

export type PreviewAnchor = "top" | "center" | "bottom";

export interface PreviewBoxStyle {
  enabled: boolean;
  color: string;
  opacity: number;
  padding: number;
  radius: number;
  width: "text" | "full";
  filled: boolean;
  outlineWidth: number;
}

export interface PreviewShadowStyle {
  color: string;
  opacity: number;
  distance: number;
  softness: number;
}

export interface PreviewGlowStyle {
  color: string;
  strength: number;
  size: number;
}

export interface TextEffectStyle {
  shadow: PreviewShadowStyle | null;
  glow: PreviewGlowStyle | null;
  /** True ASS outline width on the 1080x1920 canvas (0 when a filled box hides it). */
  assOutlinePx: number;
}

export interface PreviewHighlightBoxStyle extends PreviewBoxStyle {
  /** Colors that keywords take in turn; empty means every box has `color`. */
  colors: string[];
}

export type SubtitleMode = "line" | "highlight_word" | "keyword";

export interface EffectiveHookPreviewStyle extends HookOverlayStyle, TextEffectStyle {
  anchor: PreviewAnchor;
  offsetPct: number;
  offsetY: number;
  fontFamily: string;
  fontPct: number;
  lineHeightPct: number;
  assSize: number;
  box: PreviewBoxStyle;
}

export interface EffectiveSubtitlePreviewStyle extends SubtitleOverlayStyle, TextEffectStyle {
  mode: SubtitleMode;
  highlightColor: string;
  anchor: PreviewAnchor;
  offsetPct: number;
  offsetY: number;
  lineHeightPct: number;
  assSize: number;
  box: PreviewBoxStyle;
  highlightScale: number;
  highlightBox: PreviewHighlightBoxStyle;
  highlightFont: string | null;
  animation: CaptionAnimation;
}

export interface FontScaleEntry {
  family: string;
  ass_em_scale?: number | null;
}

export interface EffectivePreviewStyle {
  fontFamily: string;
  emScale: number;
  hook: EffectiveHookPreviewStyle;
  subtitle: EffectiveSubtitlePreviewStyle;
}

export const DEFAULT_ASS_EM_SCALE = 0.64;

export function subtitleMarginPct(outputCanvas: OutputCanvas = DEFAULT_CANVAS): number {
  return ((outputCanvas.width - captionMaxWidth(outputCanvas)) / 2 / outputCanvas.width) * 100;
}
export function subtitleWidthPct(outputCanvas: OutputCanvas = DEFAULT_CANVAS): number {
  return (captionMaxWidth(outputCanvas) / outputCanvas.width) * 100;
}
export const SUBTITLE_MARGIN_PCT = subtitleMarginPct(DEFAULT_CANVAS);
export const SUBTITLE_WIDTH_PCT = subtitleWidthPct(DEFAULT_CANVAS);

export function resolveAssEmScale(
  fontFamily: string | null | undefined,
  fonts?: ReadonlyArray<FontScaleEntry>,
): number {
  if (fontFamily && Array.isArray(fonts)) {
    const match = fonts.find((f) => f.family === fontFamily);
    if (
      match &&
      typeof match.ass_em_scale === "number" &&
      Number.isFinite(match.ass_em_scale) &&
      match.ass_em_scale > 0
    ) {
      return match.ass_em_scale;
    }
  }
  return DEFAULT_ASS_EM_SCALE;
}

export function assSizeToCqh(
  assSize: number,
  emScale: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  return ((assSize * emScale) / outputCanvas.height) * 100;
}

export function assLineHeightCqh(
  assSize: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  return (assSize / outputCanvas.height) * 100;
}

export interface SubtitleWordLike {
  w: string;
  start: number;
  end: number;
  approx?: boolean;
}

export interface ActiveSubtitleLine extends SubtitleLineLike {
  id?: number;
  words?: SubtitleWordLike[];
  /** Only kept for translated lines, whose text is in the target language. */
  source?: "translated";
  text_original?: string;
  edited?: boolean;
  /** Animation of this line only; the clip animation applies without it. */
  animation?: CaptionAnimation;
  marks?: TextMark[];
  color?: string;
}

function asAnchor(v: unknown, fallback: PreviewAnchor): PreviewAnchor {
  // The backend style uses "middle" (`Position.anchor`); "center" is accepted for older drafts.
  if (v === "middle" || v === "center") return "center";
  return v === "top" || v === "bottom" ? v : fallback;
}

function toRecord(raw: unknown): Record<string, unknown> {
  return (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
}

export function readBox(raw: unknown): PreviewBoxStyle {
  const rec = toRecord(raw);
  return {
    enabled: isBool(rec.enabled) ? rec.enabled : false,
    color: isStr(rec.color) ? rec.color : "#000000",
    opacity: isNum(rec.opacity) ? rec.opacity : 0.6,
    padding: isNum(rec.padding) ? rec.padding : 16,
    radius: isNum(rec.radius) ? rec.radius : 12,
    width: rec.width === "full" ? "full" : "text",
    filled: isBool(rec.filled) ? rec.filled : true,
    outlineWidth: isNum(rec.outline_width) ? rec.outline_width : 4,
  };
}

/** Defaults match `HighlightBox` in backend/app/domain/style.py. */
export function readHighlightBox(raw: unknown): PreviewHighlightBoxStyle {
  const { colors } = toRecord(raw);
  const box = readBox({
    color: "#FFD21F",
    opacity: 1,
    radius: 12,
    padding: 10,
    ...toRecord(raw),
    width: "text",
    filled: true,
  });
  return { ...box, colors: Array.isArray(colors) ? colors.filter(isStr) : [] };
}

export function readSubtitleMode(raw: unknown): SubtitleMode {
  return raw === "highlight_word" || raw === "keyword" ? raw : "line";
}

/** Defaults match `ShadowStyle` in backend/app/domain/style.py. */
export function readShadow(raw: unknown): PreviewShadowStyle | null {
  const rec = toRecord(raw);
  if (rec.enabled !== true) return null;
  return {
    color: isStr(rec.color) ? rec.color : "#000000",
    opacity: isNum(rec.opacity) ? rec.opacity : 0.6,
    distance: isNum(rec.distance) ? rec.distance : 6,
    softness: isNum(rec.softness) ? rec.softness : 0,
  };
}

/** Defaults match `GlowStyle` in backend/app/domain/style.py. */
function readGlow(raw: unknown): PreviewGlowStyle | null {
  const rec = toRecord(raw);
  if (rec.enabled !== true) return null;
  return {
    color: isStr(rec.color) ? rec.color : "#00B7FF",
    strength: isNum(rec.strength) ? rec.strength : 1,
    size: isNum(rec.size) ? rec.size : 12,
  };
}

/** Outline width in canvas px, zeroed when a filled vector box hides the outline. */
function assOutlineWidthPx(outlineWidth: number, box: PreviewBoxStyle): number {
  if (outlineWidth <= 0 || (box.enabled && box.filled)) return 0;
  return outlineWidth;
}

function readHighlightFont(raw: unknown, mainFont: string): string | null {
  if (!isStr(raw) || !raw || raw === mainFont) return null;
  return raw;
}

function readCaptionAnimation(raw: unknown): CaptionAnimation {
  const rec = toRecord(raw);
  return {
    mode: rec.mode === "word" || rec.mode === "active" ? rec.mode : "none",
    type: isStr(rec.type) ? rec.type : "pop",
  };
}

/** Outline width in screen pixels. A filled vector box hides the text outline, matching the ASS renderer. */
function previewOutlineWidthPx(outlineWidth: number, box: PreviewBoxStyle): number {
  if (outlineWidth <= 0 || (box.enabled && box.filled)) return 0;
  return Math.max(1, Math.min(3, Math.round(outlineWidth / 3.5)));
}

export function previewStyleFromEffective(
  style: Record<string, unknown> | null | undefined,
  fonts?: ReadonlyArray<FontScaleEntry>,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): EffectivePreviewStyle {
  const root = style ?? {};
  const fontObj = (root.font as Record<string, unknown> | undefined) ?? {};
  const sub = (root.subtitle as Record<string, unknown> | undefined) ?? {};
  const hk = (root.hook as Record<string, unknown> | undefined) ?? {};
  const subPos = (sub.position as Record<string, unknown> | undefined) ?? {};
  const hkPos = (hk.position as Record<string, unknown> | undefined) ?? {};

  const fontFamily = isStr(root.font_family)
    ? root.font_family
    : isStr(fontObj.family)
      ? fontObj.family
      : "Montserrat ExtraBold";
  const emScale = resolveAssEmScale(fontFamily, fonts);

  const hkAnchor = asAnchor(hkPos.anchor, "top");
  const hkOffsetY = toCanvasOffset(isNum(hkPos.offset_y) ? hkPos.offset_y : 260, outputCanvas);
  const hkOffsetPct = (hkOffsetY / outputCanvas.height) * 100;
  const hkTopPct = hkAnchor === "top" ? hkOffsetPct : hkAnchor === "center" ? 50 : 100 - hkOffsetPct;
  const hkSize = isNum(hk.size) ? hk.size : 84;
  const hkFontFamily = isStr(hk.font_family) && hk.font_family ? hk.font_family : fontFamily;
  const hkEmScale = resolveAssEmScale(hkFontFamily, fonts);
  const hkOutline = isNum(hk.outline_width) ? hk.outline_width : 7;
  const hkDur = hk.duration === "full" ? "full" : isNum(hk.duration) && hk.duration > 0 ? hk.duration : 3;
  const hkBox = readBox(hk.box);

  const subAnchor = asAnchor(subPos.anchor, "bottom");
  const subOffsetY = toCanvasOffset(isNum(subPos.offset_y) ? subPos.offset_y : 420, outputCanvas);
  const subOffsetPct = (subOffsetY / outputCanvas.height) * 100;
  const subSize = isNum(sub.size) ? sub.size : 104;
  const subOutline = isNum(sub.outline_width) ? sub.outline_width : 8;
  const subBox = readBox(sub.box);

  return {
    fontFamily,
    emScale,
    hook: {
      enabled: isBool(hk.enabled) ? hk.enabled : true,
      color: isStr(hk.color) ? hk.color : "#FFFFFF",
      outlineColor: isStr(hk.outline_color) ? hk.outline_color : "#000000",
      outlineWidthPx: previewOutlineWidthPx(hkOutline, hkBox),
      topPct: hkTopPct,
      durationSec: hkDur,
      anchor: hkAnchor,
      offsetPct: hkOffsetPct,
      offsetY: hkOffsetY,
      fontFamily: hkFontFamily,
      fontPct: assSizeToCqh(hkSize, hkEmScale, outputCanvas),
      lineHeightPct: assLineHeightCqh(hkSize, outputCanvas),
      assSize: hkSize,
      box: hkBox,
      shadow: readShadow(hk.shadow),
      glow: readGlow(hk.glow),
      assOutlinePx: assOutlineWidthPx(hkOutline, hkBox),
      markColor: isStr(hk.mark_color) ? hk.mark_color : null,
    },
    subtitle: {
      enabled: isBool(sub.enabled) ? sub.enabled : true,
      mode: readSubtitleMode(sub.mode),
      color: isStr(sub.color) ? sub.color : "#FFFFFF",
      outlineColor: isStr(sub.outline_color) ? sub.outline_color : "#000000",
      outlineWidthPx: previewOutlineWidthPx(subOutline, subBox),
      highlightColor: isStr(sub.highlight_color) ? sub.highlight_color : "#FFE14D",
      uppercase: isBool(sub.uppercase) ? sub.uppercase : false,
      bottomPct: subAnchor === "bottom" ? subOffsetPct : subAnchor === "center" ? 50 : 100 - subOffsetPct,
      fontPct: assSizeToCqh(subSize, emScale, outputCanvas),
      lineHeightPct: assLineHeightCqh(subSize, outputCanvas),
      assSize: subSize,
      anchor: subAnchor,
      offsetPct: subOffsetPct,
      offsetY: subOffsetY,
      box: subBox,
      shadow: readShadow(sub.shadow),
      glow: readGlow(sub.glow),
      assOutlinePx: assOutlineWidthPx(subOutline, subBox),
      highlightScale: isNum(sub.highlight_scale) ? sub.highlight_scale : 1,
      highlightBox: readHighlightBox(sub.highlight_box),
      highlightFont: readHighlightFont(sub.highlight_font, fontFamily),
      animation: readCaptionAnimation(sub.animation),
    },
  };
}

function readMarks(raw: unknown): TextMark[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((item: unknown): TextMark[] => {
    const { i, by } = toRecord(item);
    return isNum(i) ? [{ i, by: by === "user" ? "user" : "auto" }] : [];
  });
}

function readSubtitleLine(raw: unknown): ActiveSubtitleLine | null {
  const line = toRecord(raw);
  if (!isNum(line.start) || !isNum(line.end) || !isStr(line.text)) return null;
  return {
    id: isNum(line.id) ? line.id : undefined,
    start: line.start,
    end: line.end,
    text: line.text,
    words: Array.isArray(line.words) ? (line.words as SubtitleWordLike[]) : undefined,
    source: line.source === "translated" ? "translated" : undefined,
    text_original: isStr(line.text_original) ? line.text_original : undefined,
    edited: isBool(line.edited) ? line.edited : undefined,
    animation: line.animation ? readCaptionAnimation(line.animation) : undefined,
    marks: readMarks(line.marks),
    color: isStr(line.color) ? line.color : undefined,
  };
}

/** Lines of a stored clip, without the ones that cannot be shown. */
export function readSubtitleLines(subtitles: unknown): ActiveSubtitleLine[] {
  return Array.isArray(subtitles) ? subtitles.map(readSubtitleLine).filter((line) => line !== null) : [];
}

export function activeSubtitleLineAt(subtitles: unknown, t: number): ActiveSubtitleLine | null {
  return readSubtitleLines(subtitles).find((line) => t >= line.start && t < line.end) ?? null;
}
