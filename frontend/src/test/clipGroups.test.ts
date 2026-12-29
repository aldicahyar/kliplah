import { describe, expect, it } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import {
  buildClipRows,
  canReject,
  elsewhere,
  isVersion,
  rejectBlockedReason,
  twinReason,
  unqueuedInGroup,
  type ClipGroupMember,
} from "../lib/clipGroups";

function makeMember(id: string, aspect: string, status = "ready"): ClipGroupMember {
  return { id, aspect, status };
}

function makeItem(
  id: string,
  aspect: string,
  status: string,
  members: ClipGroupMember[],
  primaryId: string,
  activeRender = false,
): ClipCrossItem {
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
    status,
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-28T10:00:00Z",
    updated_at: "2026-12-28T10:00:00Z",
    duration_sec: 20,
    project_title: "Project",
    project_content_type: "podcast",
    active_render_job: activeRender
      ? { id: `job-${id}`, status: "queued", progress: 0 }
      : null,
    materials_status: "idle",
    materials_stale: false,
    group: { primary_id: primaryId, members },
  };
}

describe("lib/clipGroups", () => {
  const members: ClipGroupMember[] = [
    makeMember("p", "9:16", "ready"),
    makeMember("w", "16:9", "ready"),
    makeMember("s", "1:1", "ready"),
  ];
  const p = makeItem("p", "9:16", "ready", members, "p");
  const w = makeItem("w", "16:9", "ready", members, "p");
  const s = makeItem("s", "1:1", "ready", members, "p", true);
  const x = makeItem("x", "9:16", "ready", [makeMember("x", "9:16", "ready")], "x");

  it("identifies versions and builds indented rows when the primary is present", () => {
    expect([p, w, s, x].map(isVersion)).toEqual([false, true, true, false]);
    expect(buildClipRows([p, w, s, x]).map((r) => [r.clip.id, r.primary?.id ?? null, r.firstOfGroup])).toEqual([
      ["p", null, true],
      ["w", "p", false],
      ["s", "p", false],
      ["x", null, true],
    ]);
  });

  it("renders versions as full rows when the primary clip is in another list", () => {
    expect(buildClipRows([w, s]).map((r) => [r.clip.id, r.primary, r.firstOfGroup])).toEqual([
      ["w", null, true],
      ["s", null, false],
    ]);
  });

  it("checks reject eligibility and returns exact blocked reasons", () => {
    expect([p, w, x].map(canReject)).toEqual([false, false, true]);
    expect(rejectBlockedReason(w)).toBe("Versi tidak bisa ditolak. Tahan Hapus untuk menghapusnya.");
    expect(rejectBlockedReason(p)).toBe("Klip ini masih punya versi 16:9, 1:1. Hapus versinya dulu.");
    expect(rejectBlockedReason(x)).toBeNull();
  });

  it("links versions living in other lists for the primary clip only", () => {
    const splitMembers = [
      makeMember("p", "9:16", "ready"),
      makeMember("w", "16:9", "rendered"),
      makeMember("s", "1:1", "ready"),
      makeMember("t", "4:5", "proposed"),
    ];
    const pSplit = makeItem("p", "9:16", "ready", splitMembers, "p");
    const wSplit = makeItem("w", "16:9", "rendered", splitMembers, "p");

    expect(elsewhere(pSplit, [pSplit])).toEqual([
      { label: "1 versi di Antrean tinjau", to: "/tinjau?highlight=t" },
      { label: "1 versi di Siap render", to: "/siap-render?highlight=s" },
      { label: "1 versi di Selesai render", to: "/selesai?highlight=w" },
    ]);
    expect(elsewhere(wSplit, [wSplit])).toEqual([]);
  });

  it("detects duplicate aspects across the entire group including other lists", () => {
    expect(twinReason(members)).toBeNull();
    expect(
      twinReason([
        makeMember("p", "9:16", "ready"),
        makeMember("w1", "16:9", "ready"),
        makeMember("w2", "16:9", "rendered"),
      ]),
    ).toBe("Ada dua versi 16:9. Hapus salah satu dulu.");
    expect(
      twinReason([
        makeMember("p", "9:16", "ready"),
        makeMember("w1", "16:9", "ready"),
        makeMember("w2", "16:9", "ready"),
        makeMember("w3", "16:9", "rendered"),
      ]),
    ).toBe("Ada 3 versi 16:9. Hapus salah satu dulu.");
  });

  it("collects unqueued clip ids belonging to one group", () => {
    expect(unqueuedInGroup([p, w, s, x], "p")).toEqual(["p", "w"]);
    expect(unqueuedInGroup([p, w, s, x], "x")).toEqual(["x"]);
  });
});
