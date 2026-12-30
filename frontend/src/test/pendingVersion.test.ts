import { describe, expect, it } from "vitest";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import { hideFromGroup, hideFromList } from "../lib/pendingVersion";
import { NO_COVER, NO_SOURCE_LABEL } from "./clipFixtures";

function makeMember(id: string, aspect: string, status = "ready") {
  return { id, aspect, status };
}

function makeItem(id: string, aspect: string, members: ReturnType<typeof makeMember>[]): ClipCrossItem {
  return {
    id,
    project_id: "proj-1",
    kind: "single",
    aspect,
    origin: "ai",
    rank: 1,
    score: 80,
    llm_score: 80,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Alasan",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: `Hook ${id}`,
    hook_options: [],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "ready",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-28T10:00:00Z",
    updated_at: "2026-12-28T10:00:00Z",
    duration_sec: 20,
    project_title: "Project",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: { primary_id: "p", members },
  };
}

describe("lib/pendingVersion", () => {
  const members = [
    makeMember("p", "9:16"),
    makeMember("w", "16:9"),
    makeMember("s", "1:1"),
  ];
  const list: ClipCrossListResponse = {
    items: [makeItem("p", "9:16", members), makeItem("w", "16:9", members)],
    total: 5,
    total_pages: 2,
    page: 1,
    page_size: 2,
    status_counts: {
      proposed: 0,
      ready: 5,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    },
  };

  it("returns the exact same object when nothing is hidden or affected", () => {
    expect(hideFromList(list, new Set())).toBe(list);
    expect(hideFromList(list, new Set(["other"]))).toBe(list);
    expect(hideFromGroup(list.items[0], new Set(["other"]))).toBe(list.items[0]);
  });

  it("drops hidden items, decrements total, strips group.members, and keeps total_pages", () => {
    const filtered = hideFromList(list, new Set(["w"]));
    expect(filtered.items.map((c) => c.id)).toEqual(["p"]);
    expect(filtered.total).toBe(4);
    expect(filtered.total_pages).toBe(2);
    expect(filtered.items[0].group.members.map((m) => m.id)).toEqual(["p", "s"]);
  });

  it("strips hidden member living in another list without changing total for this list", () => {
    const filtered = hideFromList(list, new Set(["s"]));
    expect(filtered.items.map((c) => c.id)).toEqual(["p", "w"]);
    expect(filtered.total).toBe(5);
    expect(filtered.total_pages).toBe(2);
    expect(filtered.items[0].group.members.map((m) => m.id)).toEqual(["p", "w"]);
  });
});
