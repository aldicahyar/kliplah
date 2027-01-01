import type { ClipWithStyleOut } from "../api/clips";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

/** A 20 second clip with one whole part, as the editor loads it. */
export function editorClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    layout_segments: [
      { start: 0, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: false },
    ],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook uji",
    hook_options: ["Hook uji"],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {},
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
    ...overrides,
  };
}
