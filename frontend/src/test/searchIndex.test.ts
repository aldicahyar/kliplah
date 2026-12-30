import { describe, expect, it, vi } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import { NO_COVER, NO_SOURCE, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import type { ProjectSummary } from "../api/projects";
import {
  buildSearchGroups,
  buildSearchIndex,
  fetchAllClipsForSearch,
  highlightRanges,
  normalizeSearchText,
  parseSearchQuery,
  searchIndex,
} from "../lib/search";

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    source: NO_SOURCE,
    id: "proj-1",
    source_type: "youtube",
    youtube_url: "https://youtube.com/watch?v=1",
    video_id: "1",
    original_filename: null,
    title: "Ekonomi Digital Indonesia",
    channel: "Redaksi Utama",
    duration_sec: 1200,
    has_heatmap: false,
    content_type: "podcast",
    ranges: null,
    focus_prompt: null,
    source_language: "id",
    target_language: "id",
    transcript_source: "whisper",
    moment_source: "ollama",
    max_clips: 5,
    min_clip_sec: 15,
    max_clip_sec: 60,
    style: {},
    style_template_id: null,
    facecam_box: null,
    signals_available: {},
    status: "ready",
    last_completed_stage: "prepare",
    stage_timings: null,
    whisper_model: "medium",
    clip_aspect: "9:16",
    frame_mode: "auto",
    source_resolution_class: null,
    keep_source: false,
    source_deleted_at: null,
    last_activity_at: "2026-12-03T01:00:00Z",
    first_opened_at: null,
    active_job: null,
    clip_counts: {
      proposed: 1,
      ready: 0,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    },
    created_at: "2026-12-03T01:00:00Z",
    updated_at: "2026-12-03T01:00:00Z",
    last_error: null,
    ...overrides,
  };
}

function makeClip(overrides: Partial<ClipCrossItem> = {}): ClipCrossItem {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    aspect: "9:16",
    origin: "ai",
    rank: 1,
    score: 88,
    llm_score: 88,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "highlight",
    reason: "",
    pieces: [{ start_sec: 10, end_sec: 35 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Strategi Café Ekonomi",
    hook_options: ["Rahasia Bisnis Kopi", "Strategi Café Ekonomi"],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "proposed",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-03T01:00:00Z",
    updated_at: "2026-12-03T01:00:00Z",
    duration_sec: 25,
    project_title: "Ekonomi Digital Indonesia",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "proposed"),
    ...overrides,
  };
}

const ROUTES = [
  { to: "/", label: "Project" },
  { to: "/tinjau", label: "Antrean tinjau" },
  { to: "/siap-render", label: "Siap render" },
  { to: "/selesai", label: "Selesai render" },
  { to: "/ditolak", label: "Ditolak" },
  { to: "/pengaturan", label: "Pengaturan" },
] as const;

describe("search index helpers (P-05)", () => {
  it("normalizes case and diacritics and enforces multi-word AND matching", () => {
    expect(normalizeSearchText("  Café Ékonomi — Rékam ")).toBe("cafe ekonomi — rekam");

    const projects = [
      makeProject({ id: "p1", title: "Café Ekonomi Kreatif", channel: "Studio Barat" }),
      makeProject({ id: "p2", title: "Ekonomi Makro", channel: "Redaksi Timur" }),
    ];
    const clips = [
      makeClip({ id: "c1", hook_text: "Strategi Café Baru", hook_options: ["Kopi Spesial"] }),
      makeClip({
        id: "c2",
        hook_text: "Ekonomi Digital 2026",
        hook_options: ["Ekonomi Digital 2026"],
        status: "rendered",
      }),
    ];

    const matched = buildSearchGroups("EKONOMI caf", { routes: ROUTES, projects, clips });
    expect(matched.projects.map((p) => p.id)).toEqual(["p1"]);
    // c1 matches via hook_text ("Café") + project_title ("Ekonomi Digital Indonesia")
    expect(matched.clips.map((c) => c.id)).toEqual(["c1"]);

    const missed = buildSearchGroups("cafe astronomi", { routes: ROUTES, projects, clips });
    expect(missed.projects).toHaveLength(0);
    expect(missed.clips).toHaveLength(0);
    expect(missed.pages).toHaveLength(0);
  });

  it("Minor: an empty query lists the newest items in corpus order, not alphabetically", () => {
    const projects = [
      makeProject({ id: "p-new", title: "Zebra terbaru" }),
      makeProject({ id: "p-mid", title: "Mangga" }),
      makeProject({ id: "p-old", title: "Apel terlama" }),
    ];
    const groups = buildSearchGroups("", { routes: [], projects, clips: [] });
    expect(groups.projects.map((h) => h.id)).toEqual(["p-new", "p-mid", "p-old"]);
  });

  it("ranks primary title matches ahead of secondary matches, caps groups at 8, and maps status routes", () => {
    const manyProjects = Array.from({ length: 12 }, (_, idx) =>
      makeProject({
        id: `proj-${idx + 1}`,
        title: idx === 10 ? "Fokus AI Redaksi" : `Arsip Riset ${idx + 1}`,
        channel: "Kanal AI",
      }),
    );

    const statusClips: ClipCrossItem[] = [
      makeClip({ id: "c-prop", hook_text: "Klip Tinjau", hook_options: [], status: "proposed" }),
      makeClip({ id: "c-ready", hook_text: "Klip Siap", hook_options: [], status: "ready" }),
      makeClip({ id: "c-app", hook_text: "Klip Disetujui", hook_options: [], status: "approved" }),
      makeClip({ id: "c-ren", hook_text: "Klip Selesai", hook_options: [], status: "rendered" }),
      makeClip({ id: "c-fail", hook_text: "Klip Gagal", hook_options: [], status: "render_failed" }),
      makeClip({ id: "c-rej", hook_text: "Klip Ditolak", hook_options: [], status: "rejected" }),
    ];
    const cappedClips: ClipCrossItem[] = Array.from({ length: 11 }, (_, i) =>
      makeClip({ id: `c-extra-${i}`, hook_text: `Seri Klip ${i}`, hook_options: [], status: "proposed" }),
    );

    const aiResults = buildSearchGroups("ai", {
      routes: ROUTES,
      projects: manyProjects,
      clips: statusClips,
    });
    expect(aiResults.projects).toHaveLength(8);
    expect(aiResults.projects[0].id).toBe("proj-11");

    const klipResults = buildSearchGroups("klip", {
      routes: ROUTES,
      projects: [],
      clips: statusClips,
    });
    const byId = Object.fromEntries(klipResults.clips.map((hit) => [hit.id, hit]));
    expect(byId["c-prop"].to).toBe("/tinjau?highlight=c-prop");
    expect(byId["c-ready"].to).toBe("/siap-render?highlight=c-ready");
    expect(byId["c-app"].to).toBe("/siap-render?highlight=c-app");
    expect(byId["c-ren"].to).toBe("/selesai?highlight=c-ren");
    expect(byId["c-fail"].to).toBe("/selesai?highlight=c-fail");
    expect(byId["c-rej"].to).toBe("/ditolak?highlight=c-rej");

    const cappedResults = buildSearchGroups("seri", {
      routes: ROUTES,
      projects: [],
      clips: cappedClips,
    });
    expect(cappedResults.clips).toHaveLength(8);
  });

  it("paginates GET /api/clips?page=N&page_size=100 sequentially until exhausted", async () => {
    const requestedUrls: string[] = [];
    const page1Items = Array.from({ length: 100 }, (_, i) =>
      makeClip({ id: `c-p1-${i}`, hook_text: `Klip ${i}` }),
    );
    const page2Items = [makeClip({ id: "c-p2-1", hook_text: "Klip Halaman Dua" })];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes("page=1")) {
        return new Response(
          JSON.stringify({
            items: page1Items,
            total: 101,
            page: 1,
            page_size: 100,
            status_counts: {
              total: 101,
              proposed: 101,
              ready: 0,
              approved: 0,
              rendering: 0,
              rendered: 0,
              render_failed: 0,
              rejected: 0,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          items: page2Items,
          total: 101,
          page: 2,
          page_size: 100,
          status_counts: {
            total: 101,
            proposed: 101,
            ready: 0,
            approved: 0,
            rendering: 0,
            rendered: 0,
            render_failed: 0,
            rejected: 0,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const all = await fetchAllClipsForSearch();
    expect(all).toHaveLength(101);
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain("page=1");
    expect(requestedUrls[0]).toContain("page_size=100");
    expect(requestedUrls[1]).toContain("page=2");
    expect(requestedUrls[1]).toContain("page_size=100");
  });

  it("parseSearchQuery mengenali awalan klip: dan project: tanpa beda huruf besar", () => {
    expect(parseSearchQuery("klip:podcast")).toEqual({ scope: "clips", text: "podcast" });
    expect(parseSearchQuery("Project: Rapat")).toEqual({ scope: "projects", text: "Rapat" });
    expect(parseSearchQuery("KLIP:   ")).toEqual({ scope: "clips", text: "" });
    expect(parseSearchQuery("kliping")).toEqual({ scope: "all", text: "kliping" });
  });

  it("searchIndex dengan scope clips mengosongkan projects dan pages", () => {
    const idx = buildSearchIndex({
      routes: ROUTES,
      projects: [makeProject({ id: "p1", title: "Café Ásia" })],
      clips: [makeClip({ id: "c1", hook_text: "Podcast Rapat Pagi" })],
    });
    const res = searchIndex(idx, "klip:rapat");
    expect(res.clips).toHaveLength(1);
    expect(res.projects).toHaveLength(0);
    expect(res.pages).toHaveLength(0);
  });

  it("highlightRanges memetakan indeks asli pada judul berdiakritik dan huruf besar", () => {
    expect(highlightRanges("Café Ásia", ["cafe", "asia"])).toEqual([
      [0, 4],
      [5, 9],
    ]);
    expect(highlightRanges("Podcast Rapat", ["rapat"])).toEqual([[8, 13]]);
    expect(highlightRanges("Podcast Rapat", ["pod", "cast"])).toEqual([[0, 7]]);
  });

  it("hit.titleRanges terisi saat cocok di judul dan kosong bila cocok hanya di meta", () => {
    const idx = buildSearchIndex({
      routes: ROUTES,
      projects: [makeProject({ id: "p1", title: "Café Ásia", channel: "Kanal Kopi" })],
      clips: [makeClip({ id: "c1", hook_text: "Podcast Rapat Pagi" })],
    });
    const titleMatch = searchIndex(idx, "rapat");
    expect(titleMatch.clips[0]?.titleRanges).toEqual([[8, 13]]);

    const metaMatch = searchIndex(idx, "kanal");
    expect(metaMatch.projects).toHaveLength(1);
    expect(metaMatch.projects[0]?.titleRanges).toEqual([]);
  });

  it("buildSearchGroups lama tetap memberi hasil yang sama dengan searchIndex", () => {
    const corpus = {
      routes: ROUTES,
      projects: [makeProject({ id: "p1", title: "Café Ásia" })],
      clips: [makeClip({ id: "c1", hook_text: "Podcast Rapat Pagi" })],
    };
    const idx = buildSearchIndex(corpus);
    expect(buildSearchGroups("rapat", corpus)).toEqual(searchIndex(idx, "rapat"));
  });

  it("kandidat hanya dinormalisasi saat membangun indeks, bukan berulang kali saat mencari", () => {
    const normalizeSpy = vi.spyOn(String.prototype, "normalize");
    const smallIdx = buildSearchIndex({
      routes: ROUTES,
      projects: [makeProject({ id: "p1", title: "Café Ásia" })],
      clips: [makeClip({ id: "c1", hook_text: "Podcast Rapat Pagi" })],
    });
    const manyProjects = Array.from({ length: 40 }, (_, i) =>
      makeProject({ id: `p-${i}`, title: `Proyek Lain ${i}` }),
    );
    const largeIdx = buildSearchIndex({
      routes: ROUTES,
      projects: [makeProject({ id: "p1", title: "Café Ásia" }), ...manyProjects],
      clips: [makeClip({ id: "c1", hook_text: "Podcast Rapat Pagi" })],
    });
    expect(normalizeSpy.mock.calls.length).toBeGreaterThan(40);

    normalizeSpy.mockClear();
    searchIndex(smallIdx, "rapat");
    const smallSearchCalls = normalizeSpy.mock.calls.length;

    normalizeSpy.mockClear();
    searchIndex(largeIdx, "rapat");
    const largeSearchCalls = normalizeSpy.mock.calls.length;

    expect(largeSearchCalls).toBe(smallSearchCalls);
    normalizeSpy.mockRestore();
  });
});
