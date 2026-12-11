import type { ClipPiece } from "../api/clips";
import type { NormalizedPiece, TranscriptSentence } from "./clipPreview";

export type TrimEdge = "start" | "end";
export type TrimStep = "sentence+" | "sentence-" | "fine+" | "fine-";

const SENTENCE_TOLERANCE = 0.05;
const FINE_STEP_SEC = 0.5;
export const MIN_PIECE_SEC = 1.0;
const EPS = 1e-6;

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

export function nudgeBound(
  pieces: NormalizedPiece[],
  edge: TrimEdge,
  step: TrimStep,
  sentences: TranscriptSentence[],
  limits: { durationSec: number | null },
): NormalizedPiece[] | null {
  if (pieces.length === 0) return null;
  const targetIndex = edge === "start" ? 0 : pieces.length - 1;
  const piece = pieces[targetIndex];
  const current = edge === "start" ? piece.start : piece.end;

  let nextVal: number | null = null;

  if (step === "sentence+" || step === "sentence-") {
    if (sentences.length === 0) return null;
    if (edge === "start" && step === "sentence+") {
      for (let i = sentences.length - 1; i >= 0; i -= 1) {
        if (sentences[i].start < current - SENTENCE_TOLERANCE) {
          nextVal = sentences[i].start;
          break;
        }
      }
    } else if (edge === "start" && step === "sentence-") {
      for (let i = 0; i < sentences.length; i += 1) {
        if (sentences[i].start > current + SENTENCE_TOLERANCE) {
          nextVal = sentences[i].start;
          break;
        }
      }
    } else if (edge === "end" && step === "sentence+") {
      for (let i = 0; i < sentences.length; i += 1) {
        if (sentences[i].end > current + SENTENCE_TOLERANCE) {
          nextVal = sentences[i].end;
          break;
        }
      }
    } else if (edge === "end" && step === "sentence-") {
      for (let i = sentences.length - 1; i >= 0; i -= 1) {
        if (sentences[i].end < current - SENTENCE_TOLERANCE) {
          nextVal = sentences[i].end;
          break;
        }
      }
    }
  } else if (edge === "start") {
    nextVal =
      step === "fine+"
        ? Math.max(0, roundTenth(current - FINE_STEP_SEC))
        : roundTenth(current + FINE_STEP_SEC);
  } else {
    const raw =
      step === "fine+"
        ? roundTenth(current + FINE_STEP_SEC)
        : roundTenth(current - FINE_STEP_SEC);
    nextVal = limits.durationSec !== null ? Math.min(limits.durationSec, raw) : raw;
  }

  if (nextVal === null) return null;

  if (edge === "start") {
    nextVal = Math.max(0, nextVal);
    if (Math.abs(nextVal - current) < EPS) return null;
    if (nextVal >= piece.end || piece.end - nextVal < MIN_PIECE_SEC - EPS) return null;
  } else {
    if (limits.durationSec !== null) {
      nextVal = Math.min(limits.durationSec, nextVal);
    }
    if (Math.abs(nextVal - current) < EPS) return null;
    if (nextVal <= piece.start || nextVal - piece.start < MIN_PIECE_SEC - EPS) return null;
  }

  return pieces.map((item, idx) => {
    if (idx !== targetIndex) return item;
    return edge === "start"
      ? { ...item, start: nextVal }
      : { ...item, end: nextVal };
  });
}

export function clipDurationSec(pieces: NormalizedPiece[]): number {
  return pieces.reduce((acc, p) => acc + Math.max(0, p.end - p.start), 0);
}

export function durationWarning(
  totalSec: number,
  minSec: number | null,
  maxSec: number | null,
): string | null {
  if (minSec === null || maxSec === null) return null;
  if (totalSec < minSec || totalSec > maxSec) {
    return `Durasi di luar batas project (${minSec}-${maxSec} dtk).`;
  }
  return null;
}

export function toPatchPieces(
  original: unknown[],
  next: NormalizedPiece[],
): ClipPiece[] {
  return next.map((piece, idx) => {
    const raw =
      Array.isArray(original) && original[idx] && typeof original[idx] === "object"
        ? (original[idx] as Record<string, unknown>)
        : {};
    return {
      ...raw,
      project_id: piece.projectId,
      start: piece.start,
      end: piece.end,
    };
  });
}
