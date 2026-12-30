import { fetchBumperPreview, type BumperPreview } from "../../api/bumper";
import { useDrawnPreview, type DrawnPreviewState } from "../cover/useDrawnPreview";
import type { BumperPosition, BumperSpec } from "./bumperDoc";

/** Longer than for a cover: a whole video is made each time. */
export const BUMPER_PREVIEW_DELAY_MS = 600;

export type BumperPreviewState = DrawnPreviewState<BumperPreview>;

export interface BumperPreviewArgs {
  clipId: string;
  position: BumperPosition;
  bumper: BumperSpec | null;
  /** Changes with everything outside `bumper` that the video depends on. */
  revision: string;
  enabled: boolean;
}

/** The intro or outro as the server makes it. */
export function useBumperPreview({ clipId, position, bumper, revision, enabled }: BumperPreviewArgs): BumperPreviewState {
  return useDrawnPreview({
    // By kind too: the places of a card say nothing about a video.
    owner: `${clipId}/${position}/${bumper?.kind ?? ""}`,
    spec: bumper,
    revision,
    enabled,
    delayMs: BUMPER_PREVIEW_DELAY_MS,
    failedText: "Bumper gagal disusun.",
    ask: (spec, signal) => fetchBumperPreview(clipId, position, spec, signal),
  });
}
