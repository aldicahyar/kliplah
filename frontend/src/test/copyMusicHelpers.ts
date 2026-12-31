import type { ClipCrossItem, ClipWithStyleOut } from "../api/clips";
import type { components } from "../api/schema";
import type { ClipAudio, MusicTrack, SfxItem } from "../editor/audio/clipAudio";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

const NOT_UPLOADED: components["schemas"]["PlatformUploadStateOut"] = { uploaded: false, uploaded_at: null };

export function makeSong(overrides: Partial<MusicTrack> = {}): MusicTrack {
  return { asset_id: "lagu-1", start: 0, end: null, offset: 4, fade_in: 0.5, fade_out: 1.5, auto_level: false, ...overrides };
}

export function makeEffect(id: string): SfxItem {
  return { id, source: "builtin", sound_id: "pop", start: 2, volume: 100, auto: false };
}

export function makeAudio(overrides: Partial<ClipAudio> = {}): ClipAudio {
  return { voice_volume: 100, music_volume: 20, sfx_volume: 80, music: null, sfx: [], ...overrides };
}

/** A clip as the lists return it: video "p1", no music, waiting for review. */
export function makeListClip(id: string, overrides: Partial<ClipCrossItem> = {}): ClipCrossItem {
  return {
    id,
    project_id: "p1",
    kind: "single",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 80,
    llm_score: 80,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "",
    pieces: [{ project_id: "p1", start: 0, end: 20 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    audio: makeAudio(),
    hook_text: `Klip ${id}`,
    hook_options: [],
    subtitles: [],
    captions: {},
    platform_uploads: { tiktok: NOT_UPLOADED, reels: NOT_UPLOADED, shorts: NOT_UPLOADED },
    status: "proposed",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup(id),
    created_at: "2026-12-31T00:00:00Z",
    updated_at: "2026-12-31T00:00:00Z",
    duration_sec: 20,
    project_title: "Podcast",
    active_render_job: null,
    materials_stale: false,
    ...overrides,
  };
}

/** The same clip as `GET` and `PATCH /api/clips/{id}` return it. */
export function makeFullClip(id: string, overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  const { platform_uploads: _uploads, duration_sec: _duration, project_title: _title, ...clip } = makeListClip(id);
  return { ...clip, effective_style: {}, ...overrides };
}

export function renderJob(status: string): components["schemas"]["ActiveRenderJobOut"] {
  return { id: "job-1", status, progress: 0 };
}
