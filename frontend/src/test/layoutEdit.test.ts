import { describe, expect, it } from "vitest";
import {
  availableLayouts,
  BOUNDARY_NUDGE_SEC,
  canMergeWithNext,
  canSplitAt,
  defaultParamsForLayout,
  findSegmentIndexAt,
  LAYOUT_LABELS,
  LAYOUT_PARAM_RANGES,
  mergeSegmentWithNext,
  MIN_PART_SEC,
  moveBoundary,
  parseLayoutSegments,
  pieceBoundaries,
  setSegmentLayout,
  setSegmentParam,
  splitSegmentAt,
  ZOOM_RANGE,
  type LayoutSegment,
} from "../lib/layoutEdit";

describe("layoutEdit", () => {
  it("exposes expected constants and labels", () => {
    expect(MIN_PART_SEC).toBe(0.5);
    expect(BOUNDARY_NUDGE_SEC).toBe(0.5);
    expect(ZOOM_RANGE).toEqual([1, 3]);
    expect(LAYOUT_LABELS.face_crop).toBe("Wajah");
    expect(LAYOUT_LABELS.stack).toContain("Tumpuk dua sumber");
    expect(LAYOUT_LABELS.people_split).toBe("Bagi layar");
  });

  it("computes pieceBoundaries on output timeline", () => {
    expect(pieceBoundaries([{ project_id: "p1", start: 10, end: 30 }])).toEqual([]);
    expect(
      pieceBoundaries([
        { project_id: "p1", start: 10, end: 30 },
        { project_id: "p1", start: 50, end: 65 },
      ]),
    ).toEqual([20]);
  });

  it("splits [0, 30] at 8 into [0, 8] and [8, 30] with user_override", () => {
    const segs: LayoutSegment[] = [
      {
        start: 0,
        end: 30,
        layout: "face_crop",
        params: { x: 0.4, zoom: 1.5 },
        piece_index: 0,
        user_override: false,
      },
    ];
    expect(canSplitAt(segs, 8, [])).toBe(true);
    const out = splitSegmentAt(segs, 8);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      start: 0,
      end: 8,
      layout: "face_crop",
      params: { x: 0.4, zoom: 1.5 },
      user_override: true,
    });
    expect(out[1]).toMatchObject({
      start: 8,
      end: 30,
      layout: "face_crop",
      params: { x: 0.4, zoom: 1.5 },
      user_override: true,
    });
  });

  it("canSplitAt returns false within 0.3s of edge or on piece boundary", () => {
    const segs: LayoutSegment[] = [
      { start: 0, end: 20, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      { start: 20, end: 35, layout: "fit_blur", params: {}, piece_index: 1, user_override: false },
    ];
    expect(canSplitAt(segs, 0.3, [20])).toBe(false);
    expect(canSplitAt(segs, 19.7, [20])).toBe(false);
    expect(canSplitAt(segs, 20, [20])).toBe(false);
    expect(canSplitAt(segs, 20.3, [20])).toBe(false);
    expect(canSplitAt(segs, 10, [20])).toBe(true);
  });

  it("moveBoundary clamps to MIN_PART_SEC and does not cross piece boundary", () => {
    const twoPieces: LayoutSegment[] = [
      { start: 0, end: 10, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      { start: 10, end: 20, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      { start: 20, end: 35, layout: "face_crop", params: {}, piece_index: 1, user_override: false },
    ];
    const moved = moveBoundary(twoPieces, 0, 25, [20]);
    expect(moved[0].end).toBe(19.5);
    expect(moved[1].start).toBe(19.5);
    expect(moved[0].user_override).toBe(true);
    expect(moved[1].user_override).toBe(true);

    // Boundary between different pieces cannot move
    const cross = moveBoundary(twoPieces, 1, 22, [20]);
    expect(cross[1].end).toBe(20);
    expect(cross[2].start).toBe(20);
  });

  it("mergeSegmentWithNext merges same-piece segments and refuses across pieces", () => {
    const segs: LayoutSegment[] = [
      { start: 0, end: 8, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      { start: 8, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      { start: 20, end: 35, layout: "fit_solid", params: {}, piece_index: 1, user_override: false },
    ];
    const merged = mergeSegmentWithNext(segs, 0);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ start: 0, end: 20, layout: "face_crop", user_override: true });

    // Refuses across piece_index
    const refused = mergeSegmentWithNext(merged, 0);
    expect(refused).toHaveLength(2);
  });

  it("setSegmentParam clamps zoom to ZOOM_RANGE [1, 3]", () => {
    const seg: LayoutSegment = {
      start: 0,
      end: 10,
      layout: "face_crop",
      params: { x: 0.5, zoom: 1 },
      piece_index: 0,
      user_override: false,
    };
    const updated = setSegmentParam(seg, "zoom", 5);
    expect(updated.params.zoom).toBe(3);
    expect(updated.user_override).toBe(true);

    const low = setSegmentParam(seg, "zoom", 0.2);
    expect(low.params.zoom).toBe(1);
  });

  it("setSegmentLayout applies defaults and marks user_override", () => {
    const seg: LayoutSegment = {
      start: 0,
      end: 10,
      layout: "face_crop",
      params: { x: 0.5, zoom: 1 },
      piece_index: 0,
      user_override: false,
    };
    const updated = setSegmentLayout(seg, "fit_solid");
    expect(updated.layout).toBe("fit_solid");
    expect(updated.params).toEqual({ y: -0.15, scale: 1, color: null });
    expect(updated.user_override).toBe(true);
  });

  it("availableLayouts hides facecam layouts without facecam and never includes stack", () => {
    const withoutFacecam = availableLayouts(false);
    expect(withoutFacecam).toEqual(["face_crop", "fit_blur", "fit_solid"]);
    expect(withoutFacecam).not.toContain("stack");

    const withFacecam = availableLayouts(true);
    expect(withFacecam).not.toContain("people_split");
    expect(withFacecam).toEqual([
      "face_crop",
      "fit_blur",
      "fit_solid",
      "facecam_gameplay",
      "gameplay_full",
      "facecam_full",
    ]);
    expect(withFacecam).not.toContain("stack");
  });

  it("preserves existing stack segment and unknown fields when splitting another segment", () => {
    const stackParams = {
      top: { x: 0.5, zoom: 1.2 },
      bottom: { x: 0.5, zoom: 1.0 },
      split: 0.5,
      secondary: { project_id: "proj-2", start: 4.0 },
    };
    const segs = parseLayoutSegments([
      {
        start: 0,
        end: 12,
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        piece_index: 0,
        user_override: false,
        extra_flag: "keep",
      },
      {
        start: 12,
        end: 25,
        layout: "stack",
        params: stackParams,
        piece_index: 0,
        user_override: true,
      },
    ]);
    const out = splitSegmentAt(segs, 5);
    expect(out).toHaveLength(3);
    expect(out[0].extra_flag).toBe("keep");
    expect(out[2].layout).toBe("stack");
    expect(out[2].params).toEqual(stackParams);
  });

  it("canSplitAt and canMergeWithNext return false for stack segments", () => {
    const segs = parseLayoutSegments([
      { start: 0, end: 12, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      { start: 12, end: 25, layout: "stack", params: {}, piece_index: 0, user_override: true },
      { start: 25, end: 35, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
    ]);
    expect(canSplitAt(segs, 18, [])).toBe(false);
    expect(canMergeWithNext(segs, 0)).toBe(false);
    expect(canMergeWithNext(segs, 1)).toBe(false);
  });

  it("default params never contain focus_y", () => {
    expect(LAYOUT_PARAM_RANGES.face_crop.focus_y).toEqual({
      min: 0,
      max: 1,
      default: 0.5,
      optional: true,
    });
    expect(LAYOUT_PARAM_RANGES.gameplay_full.focus_y).toEqual({
      min: 0,
      max: 1,
      default: 0.5,
      optional: true,
    });
    expect(defaultParamsForLayout("face_crop")).toEqual({ x: 0.5, zoom: 1 });
    expect(defaultParamsForLayout("gameplay_full")).toEqual({ x: 0.5, zoom: 1 });
  });
});

describe("findSegmentIndexAt", () => {
  const part = (start: number, end: number): LayoutSegment => ({
    start, end, layout: "fit_blur", params: {}, piece_index: 0, user_override: false,
  });

  it("gives a boundary to the part that starts there, as the stage shows it", () => {
    const parts = [part(0, 6), part(6, 10)];
    expect([0, 5.9, 6, 10].map((t) => findSegmentIndexAt(parts, t))).toEqual([0, 0, 1, 1]);
    expect(findSegmentIndexAt(parts, 11)).toBe(-1);
  });
});
