import { describe, expect, it } from "vitest";
import { applyNames, carryNames } from "../lib/nameApply";
import { splitSegmentAt, type LayoutSegment } from "../lib/layoutEdit";
import { applyPeopleSplit } from "../lib/splitApply";

function seg(start: number, end: number, layout: LayoutSegment["layout"] = "fit_blur", extra: Partial<LayoutSegment> = {}): LayoutSegment {
  return {
    start,
    end,
    layout,
    params: {},
    piece_index: 0,
    user_override: false,
    ...extra,
  };
}

describe("lib/nameApply", () => {
  it("preserves names across whole-clip layout changes (same case as backend Task 1)", () => {
    const old = [seg(0, 4, "face_crop", { person: { name: "Budi", role: "" } }), seg(4, 9, "fit_blur")];
    const out = carryNames(old, [seg(0, 9, "fit_blur")]);
    expect(out.map((s) => [s.start, s.end, s.layout, s.person ?? null])).toEqual([
      [0, 4, "fit_blur", { name: "Budi", role: "" }],
      [4, 9, "fit_blur", null],
    ]);
    expect(out[0].user_override).toBe(true);
  });

  it("applies one name to ordinary segments, preserves color/transition/params, and clears when empty", () => {
    const tr = { type: "dip_black" as const, duration: 0.3 };
    const color = { mode: "custom" as const, brightness: 10, contrast: 0, saturation: 0, temperature: 0 };
    const base = [seg(0, 8, "face_crop", { params: { x: 0.3, zoom: 1.5 }, transition: tr, color })];
    const named = applyNames(base, [{ start: 2, end: 6 }], [{ name: "Rina", role: "Tamu" }]);
    expect(named).toHaveLength(3);
    expect(named[0].transition).toEqual(tr);
    expect(named[1].person).toEqual({ name: "Rina", role: "Tamu" });
    expect(named[1].params).toEqual({ x: 0.3, zoom: 1.5 });
    expect(named[1].color).toEqual(color);
    expect(named[1].transition).toBeUndefined();
    expect(named[2].transition).toBeUndefined();

    const cleared = applyNames(named, [{ start: 2, end: 6 }], [{ name: "", role: "" }]);
    expect(cleared[1].person).toBeUndefined();
  });

  it("applies 2-3 names only to people_split with matching count, and leaves other parts alone", () => {
    const splitSeg = seg(0, 6, "people_split", {
      params: { people: [{ x: 0.2, y: 0.5, zoom: 1.5 }, { x: 0.8, y: 0.5, zoom: 1.5 }] },
    });
    const ordinary = seg(6, 10, "face_crop");
    const out = applyNames(
      [splitSeg, ordinary],
      [{ start: 0, end: 10 }],
      [{ name: "Budi", role: "Host" }, { name: "Rina", role: "" }],
    );
    expect(out[0].params.people).toEqual([
      { x: 0.2, y: 0.5, zoom: 1.5, name: "Budi", role: "Host" },
      { x: 0.8, y: 0.5, zoom: 1.5, name: "Rina" },
    ]);
    expect(out[1].person).toBeUndefined();
  });

  it("keeps person when splitting a named part and when switching to people_split and back", () => {
    const named = [seg(0, 6, "face_crop", { person: { name: "Budi", role: "Host" } })];
    const [left, right] = splitSegmentAt(named, 3);
    expect(left.person).toEqual({ name: "Budi", role: "Host" });
    expect(right.person).toEqual({ name: "Budi", role: "Host" });

    const asSplit = applyPeopleSplit(named, [{ start: 0, end: 6 }], [
      { x: 0.2, y: 0.5, zoom: 1.5 },
      { x: 0.8, y: 0.5, zoom: 1.5 },
    ]);
    expect(asSplit[0].person).toEqual({ name: "Budi", role: "Host" });
  });
});
