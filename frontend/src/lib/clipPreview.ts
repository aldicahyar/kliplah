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

  const topPct = Math.max(6, Math.min(35, Math.round((rawOffsetY / 1920) * 100)));
  const outlineWidthPx = Math.max(1, Math.min(3, Math.round(rawOutline / 3.5)));

  return {
    enabled,
    color,
    outlineColor,
    outlineWidthPx,
    topPct,
  };
}

/** Build a crisp 8-directional outline text-shadow approximating ASS/render outline. */
export function buildHookTextShadow(outlineColor: string, widthPx: number): string {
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
