import { fetchCoverPreview, type CoverPreview } from "../../api/cover";
import type { CoverSpec } from "./coverDoc";
import { useDrawnPreview, type DrawnPreviewState } from "./useDrawnPreview";

export const COVER_PREVIEW_DELAY_MS = 400;

export type CoverPreviewState = DrawnPreviewState<CoverPreview>;

export interface CoverPreviewArgs {
  clipId: string;
  cover: CoverSpec | null;
  /** Changes with everything outside `cover` that the picture depends on. */
  revision: string;
  enabled: boolean;
}

/** The cover as the server draws it. */
export function useCoverPreview({ clipId, cover, revision, enabled }: CoverPreviewArgs): CoverPreviewState {
  return useDrawnPreview({
    owner: clipId,
    spec: cover,
    revision,
    enabled,
    delayMs: COVER_PREVIEW_DELAY_MS,
    failedText: "Sampul gagal disusun.",
    ask: (spec, signal) => fetchCoverPreview(clipId, spec, signal),
  });
}
