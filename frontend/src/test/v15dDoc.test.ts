import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import sharedCases from "../../../shared/transition_rule_cases.json";
import type { ClipWithStyleOut } from "../api/clips";
import {
  diffDocToPatch,
  docFromClip,
  nearestJoinIndex,
  reduceDoc,
  zoomAddability,
  type DocContext,
  type EditDoc,
} from "../editor/doc";
import { parseEffectDragPayload } from "../editor/effectUi";
import { duplicateCommand, splitCommand } from "../editor/timelineCommands";
import { useEditorDoc } from "../editor/useEditorDoc";
import { TABLE } from "../editor/videoEffects";
import { parseLayoutSegments, type LayoutSegment } from "../lib/layoutEdit";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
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
    pieces: [{ project_id: "proj-1", start: 10, end: 30 }],
    layout_segments: [
      {
        start: 0,
        end: 10,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: false,
      },
      {
        start: 10,
        end: 20,
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        piece_index: 0,
        user_override: false,
      },
    ],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    effects: [],
    hook_text: "Judul awal",
    hook_options: ["Judul awal"],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {
      font: { family: "Poppins" },
      hook: { enabled: true, size: 64 },
      subtitle: { size: 56 },
    },
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
    ...overrides,
  };
}

function makeCtx(overrides: Partial<DocContext> = {}): DocContext {
  return {
    duration: 20,
    language: "id",
    boundaries: [],
    hasFacecam: false,
    autoLayout: null,
    ...overrides,
  };
}

describe("V15d document model & actions", () => {
  it("addZoom at playhead uses table defaults", () => {
    const doc = docFromClip(makeClip());
    const next = reduceDoc(doc, { type: "addZoom", t: 2.0, motion: "smooth", id: "z1" }, makeCtx());
    expect(next.effects).toEqual([
      {
        id: "z1",
        type: "zoom",
        start: 2.0,
        end: 2.0 + TABLE.zoom.default_len,
        scale: TABLE.zoom.default_scale,
        motion: "smooth",
        x: 0.5,
        y: 0.5,
      },
    ]);
  });

  it("addZoom clipped to next block", () => {
    const doc = docFromClip(
      makeClip({
        effects: [
          { id: "z2", type: "zoom", start: 5.0, end: 7.0, scale: 1.4, motion: "instant", x: 0.5, y: 0.5 },
        ],
      }),
    );
    const next = reduceDoc(doc, { type: "addZoom", t: 4.1, motion: "slow", id: "z1" }, makeCtx());
    expect(next.effects.map((e) => [e.id, e.start, e.end])).toEqual([
      ["z1", 4.1, 5.0],
      ["z2", 5.0, 7.0],
    ]);
  });

  it("addZoom refused inside block / no room / at cap", () => {
    const base = docFromClip(
      makeClip({
        effects: [
          { id: "z1", type: "zoom", start: 2.0, end: 4.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
        ],
      }),
    );
    expect(zoomAddability(base, 3.0)).toEqual({ ok: false, reason: "inside" });
    expect(reduceDoc(base, { type: "addZoom", t: 3.0, motion: "smooth", id: "z2" }, makeCtx())).toBe(base);

    expect(zoomAddability(base, 1.9)).toEqual({ ok: false, reason: "noRoom" });
    expect(reduceDoc(base, { type: "addZoom", t: 1.9, motion: "smooth", id: "z2" }, makeCtx())).toBe(base);

    const atEnd = docFromClip(makeClip());
    expect(zoomAddability(atEnd, 19.85, 20)).toEqual({ ok: false, reason: "noRoom" });

    const thirty = Array.from({ length: 30 }, (_, i) => ({
      id: `b${i}`,
      type: "zoom" as const,
      start: i * 0.5,
      end: i * 0.5 + 0.3,
      scale: 1.3,
      motion: "instant" as const,
      x: 0.5,
      y: 0.5,
    }));
    const capped = docFromClip(makeClip({ effects: thirty }));
    expect(zoomAddability(capped, 16.0, 20)).toEqual({ ok: false, reason: "cap" });
    expect(reduceDoc(capped, { type: "addZoom", t: 16.0, motion: "smooth", id: "extra" }, makeCtx())).toBe(capped);
  });

  it("setZoomTimes clamps to neighbours", () => {
    const doc = docFromClip(
      makeClip({
        effects: [
          { id: "z1", type: "zoom", start: 1.0, end: 3.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
          { id: "z2", type: "zoom", start: 4.0, end: 6.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
          { id: "z3", type: "zoom", start: 8.0, end: 10.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
        ],
      }),
    );
    const next = reduceDoc(doc, { type: "setZoomTimes", id: "z2", start: 2.0, end: 9.0 }, makeCtx());
    const z2 = next.effects.find((e) => e.id === "z2");
    expect(z2).toMatchObject({ start: 3.0, end: 8.0 });
  });

  it("duplicateZoom refused without room and works when free room exists", () => {
    const tightDoc = docFromClip(
      makeClip({
        effects: [
          { id: "z1", type: "zoom", start: 1.0, end: 3.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
          { id: "z2", type: "zoom", start: 3.1, end: 5.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
        ],
      }),
    );
    expect(reduceDoc(tightDoc, { type: "duplicateZoom", id: "z1", newId: "z3" }, makeCtx())).toBe(tightDoc);

    const roomyDoc = docFromClip(
      makeClip({
        effects: [
          { id: "z1", type: "zoom", start: 1.0, end: 2.5, scale: 1.4, motion: "instant", x: 0.3, y: 0.7 },
        ],
      }),
    );
    const cmd = duplicateCommand({ kind: "effect", id: "z1" }, roomyDoc, makeCtx(), "z_dup");
    expect(cmd).toEqual({ type: "duplicateZoom", id: "z1", newId: "z_dup" });
    const after = reduceDoc(roomyDoc, cmd!, makeCtx());
    expect(after.effects).toHaveLength(2);
    expect(after.effects[1]).toMatchObject({ id: "z_dup", start: 2.5, end: 4.0, scale: 1.4, x: 0.3, y: 0.7 });
  });

  it("splitZoomAt keeps both >= 0.2", () => {
    const doc = docFromClip(
      makeClip({
        effects: [
          { id: "z1", type: "zoom", start: 2.0, end: 5.0, scale: 1.5, motion: "smooth", x: 0.4, y: 0.6 },
        ],
      }),
    );
    expect(reduceDoc(doc, { type: "splitZoomAt", id: "z1", t: 2.1, newId: "z2" }, makeCtx())).toBe(doc);
    expect(reduceDoc(doc, { type: "splitZoomAt", id: "z1", t: 4.9, newId: "z2" }, makeCtx())).toBe(doc);

    const cmd = splitCommand({ kind: "effect", id: "z1" }, doc, makeCtx(), 3.4, "z2");
    expect(cmd).toEqual({ type: "splitZoomAt", id: "z1", t: 3.4, newId: "z2" });
    const split = reduceDoc(doc, cmd!, makeCtx());
    expect(split.effects).toEqual([
      { id: "z1", type: "zoom", start: 2.0, end: 3.4, scale: 1.5, motion: "smooth", x: 0.4, y: 0.6 },
      { id: "z2", type: "zoom", start: 3.4, end: 5.0, scale: 1.5, motion: "smooth", x: 0.4, y: 0.6 },
    ]);
  });

  it("nearestJoinIndex ties pick earlier", () => {
    const segs: LayoutSegment[] = [
      { start: 0, end: 4, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      { start: 4, end: 8, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      { start: 8, end: 12, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
    ];
    expect(nearestJoinIndex(segs.slice(0, 1), 2)).toBeNull();
    expect(nearestJoinIndex(segs, 6.0)).toBe(1);
    expect(nearestJoinIndex(segs, 7.0)).toBe(2);
  });

  it("applyTransitionToAll is one history entry and sets all joins >= 1", () => {
    const segs: LayoutSegment[] = [
      { start: 0, end: 4, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      { start: 4, end: 8, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      { start: 8, end: 12, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
    ];
    const doc: EditDoc = docFromClip(makeClip({ layout_segments: segs }));
    const next = reduceDoc(
      doc,
      { type: "applyTransitionToAll", transition: { type: "flash", duration: 0.2 } },
      makeCtx({ duration: 12 }),
    );
    expect(next.layout_segments[0].transition).toBeUndefined();
    expect(next.layout_segments[1].transition).toEqual({ type: "flash", duration: 0.2 });
    expect(next.layout_segments[2].transition).toEqual({ type: "flash", duration: 0.2 });
  });

  it("Item 17: applyTransitionToAll one undo via useEditorDoc restores all previous transitions", async () => {
    const segs: LayoutSegment[] = [
      { start: 0, end: 4, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      { start: 4, end: 8, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      {
        start: 8,
        end: 12,
        layout: "fit_blur",
        params: {},
        piece_index: 0,
        user_override: false,
        transition: { type: "dip_white", duration: 0.6 },
      },
    ];
    const clip = makeClip({ pieces: [{ project_id: "proj-1", start: 10, end: 22 }], layout_segments: segs });
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/transcript")) {
        return new Response(JSON.stringify({ language: "id", duration: 60, sentences: [] }), { status: 200 });
      }
      if (url.includes("/projects/")) {
        return new Response(
          JSON.stringify({
            project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
            active_job: null,
            ranges: [],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(clip), { status: 200 });
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    try {
      const { result } = renderHook(
        () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
        { wrapper },
      );
      await waitFor(() => expect(result.current.doc).not.toBeNull());
      act(() => {
        result.current.dispatch({
          type: "applyTransitionToAll",
          transition: { type: "flash", duration: 0.2 },
        });
      });
      expect(result.current.doc?.layout_segments[1].transition).toEqual({ type: "flash", duration: 0.2 });
      expect(result.current.doc?.layout_segments[2].transition).toEqual({ type: "flash", duration: 0.2 });
      act(() => {
        result.current.undo();
      });
      expect(result.current.doc?.layout_segments[1].transition).toBeUndefined();
      expect(result.current.doc?.layout_segments[2].transition).toEqual({ type: "dip_white", duration: 0.6 });
    } finally {
      globalThis.fetch = origFetch;
      qc.clear();
    }
  });

  it("shared transition rules: splitPartAt, mergePart, moveBoundary, wholeClipLayout, restoreAutoLayout", () => {
    const toSegs = (raw: unknown): LayoutSegment[] =>
      parseLayoutSegments(Array.isArray(raw) ? raw : []);
    // 1. split
    const splitDoc = docFromClip(
      makeClip({ layout_segments: toSegs(sharedCases.split.segments) }),
    );
    const afterSplit = reduceDoc(
      splitDoc,
      { type: "splitPartAt", t: sharedCases.split.t },
      makeCtx({ duration: 10 }),
    );
    expect(afterSplit.layout_segments.map((s) => s.transition ?? null)).toEqual(
      sharedCases.split.expected_transitions,
    );

    // 2. merge
    const mergeDoc = docFromClip(
      makeClip({ layout_segments: toSegs(sharedCases.merge.segments) }),
    );
    const afterMerge = reduceDoc(
      mergeDoc,
      { type: "mergePart", index: sharedCases.merge.merge_index },
      makeCtx({ duration: 10 }),
    );
    expect(afterMerge.layout_segments.map((s) => s.transition ?? null)).toEqual(
      sharedCases.merge.expected_transitions,
    );

    // 3. move_boundary
    const moveDoc = docFromClip(
      makeClip({ layout_segments: toSegs(sharedCases.move_boundary.segments) }),
    );
    const afterMove = reduceDoc(
      moveDoc,
      {
        type: "moveBoundary",
        index: sharedCases.move_boundary.index,
        t: sharedCases.move_boundary.new_end,
      },
      makeCtx({ duration: 10 }),
    );
    expect(afterMove.layout_segments[1].start).toBe(sharedCases.move_boundary.expected_start);
    expect(afterMove.layout_segments[1].transition).toEqual(sharedCases.move_boundary.expected_transition);

    // 4. whole_clip reattaches piece join transitions within 1 ms
    const wholeDoc = docFromClip(
      makeClip({
        pieces: [
          { project_id: "proj-1", start: 0, end: 4 },
          { project_id: "proj-1", start: 4, end: 10 },
        ],
        layout_segments: toSegs(sharedCases.whole_clip.segments),
      }),
    );
    const afterWhole = reduceDoc(
      wholeDoc,
      { type: "wholeClipLayout", kind: "full" },
      makeCtx({
        duration: sharedCases.whole_clip.duration,
        boundaries: sharedCases.whole_clip.boundaries,
      }),
    );
    expect(afterWhole.layout_segments.map((s) => s.transition ?? null)).toEqual(
      sharedCases.whole_clip.expected_transitions,
    );

    // 5. restore_auto strips auto transition & color then reattaches current join transitions
    const restoreDoc = docFromClip(
      makeClip({
        layout_segments: toSegs(sharedCases.restore_auto.current_segments),
        auto_layout_segments: sharedCases.restore_auto.auto_segments.map((seg) => ({ ...seg })),
      }),
    );
    const afterRestore = reduceDoc(
      restoreDoc,
      { type: "restoreAutoLayout" },
      makeCtx({
        duration: 10,
        boundaries: [4.0],
        autoLayout: toSegs(sharedCases.restore_auto.auto_segments),
      }),
    );
    expect(afterRestore.layout_segments.map((s) => s.transition ?? null)).toEqual(
      sharedCases.restore_auto.expected_transitions,
    );
    expect("color" in afterRestore.layout_segments[0]).toBe(false);
  });

  it("transition does not set user_override and normalized diff avoids spurious patches", () => {
    const segs: LayoutSegment[] = [
      { start: 0, end: 4, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      { start: 4, end: 10, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
    ];
    const doc = docFromClip(makeClip({ layout_segments: segs }));
    const after = reduceDoc(
      doc,
      { type: "setTransition", index: 1, transition: { type: "dip_black", duration: 0.4 } },
      makeCtx({ duration: 10 }),
    );
    expect(after.layout_segments[1].user_override).toBe(false);

    const withExplicitNull = {
      ...doc,
      layout_segments: doc.layout_segments.map((s, i) =>
        i === 1 ? { ...s, transition: null } : s,
      ),
    };
    expect(diffDocToPatch(doc, withExplicitNull)).toBeNull();
  });

  it("Item 17: parseEffectDragPayload rejects invalid kind, invalid type, array, or non-object", () => {
    expect(parseEffectDragPayload("")).toBeNull();
    expect(parseEffectDragPayload("123")).toBeNull();
    expect(parseEffectDragPayload("null")).toBeNull();
    expect(parseEffectDragPayload("[]")).toBeNull();
    expect(parseEffectDragPayload('"zoom"')).toBeNull();
    expect(parseEffectDragPayload(JSON.stringify({ kind: "sticker", type: "flash" }))).toBeNull();
    expect(parseEffectDragPayload(JSON.stringify({ kind: "zoom", motion: "warp" }))).toBeNull();
    expect(parseEffectDragPayload(JSON.stringify({ kind: "transition", type: "dissolve" }))).toBeNull();
    expect(parseEffectDragPayload(JSON.stringify({ kind: "zoom", motion: "instant" }))).toEqual({
      kind: "zoom",
      motion: "instant",
    });
    expect(parseEffectDragPayload(JSON.stringify({ kind: "transition", type: "dip_white" }))).toEqual({
      kind: "transition",
      type: "dip_white",
    });
  });
});
