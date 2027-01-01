import { describe, expect, it } from "vitest";
import type { SplitShot } from "../api/split";
import { nameTargets } from "../editor/names/nameTargets";
import type { Layout, LayoutSegment } from "../lib/layoutEdit";

const TWO = [{ x: 0.25, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.4, zoom: 2 }];
const OTHER = [{ x: 0.35, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.4, zoom: 2 }];
const shot = (id: number, start: number, end: number, similar: number[] = []): SplitShot => ({
  id, start, end, similar, picture_url: `/gambar/${id}`,
});
const SHOTS = [shot(0, 0, 4, [2, 3]), shot(1, 4, 8), shot(2, 8, 12, [0]), shot(3, 12, 16, [0])];
const seg = (
  start: number,
  end: number,
  layout: Layout,
  extra: Partial<LayoutSegment> = {},
): LayoutSegment => ({
  start, end, layout, params: {}, piece_index: 0, user_override: false, ...extra,
});

describe("editor/names/nameTargets", () => {
  it("offers non-split shots for ordinary parts and unchecks ones with a different name", () => {
    const segments = [
      seg(0, 4, "face_crop", { person: { name: "Budi", role: "Host" } }),
      seg(4, 8, "people_split", { params: { people: TWO } }),
      seg(8, 12, "face_crop", { person: { name: "Rina", role: "" } }),
      seg(12, 16, "face_crop"),
    ];
    const result = nameTargets({
      shots: SHOTS,
      segments,
      part: { start: 0, end: 4 },
      at: 1,
      initial: [{ name: "Budi", role: "Host" }],
    });
    expect(result.own).toEqual({ start: 0, end: 4 });
    expect(result.offers.map((o) => [o.at, o.similar, o.checked, o.note])).toEqual([
      [8, true, false, "Rina"],
      [12, true, true, null],
    ]);
  });

  it("offers only matching samePeople split shots when naming a people_split part", () => {
    const namedTwo = [
      { ...TWO[0], name: "Budi", role: "Host" },
      { ...TWO[1], name: "Rina", role: "Tamu" },
    ];
    const otherNames = [
      { ...TWO[0], name: "Dono", role: "" },
      { ...TWO[1], name: "Kasino", role: "" },
    ];
    const segments = [
      seg(0, 4, "people_split", { params: { people: namedTwo } }),
      seg(4, 8, "people_split", { params: { people: OTHER } }),
      seg(8, 12, "people_split", { params: { people: otherNames } }),
      seg(12, 16, "people_split", { params: { people: TWO } }),
    ];
    const result = nameTargets({
      shots: SHOTS,
      segments,
      part: { start: 0, end: 4 },
      at: 1,
      initial: [{ name: "Budi", role: "Host" }, { name: "Rina", role: "Tamu" }],
      splitPeople: namedTwo,
    });
    expect(result.offers.map((o) => [o.at, o.similar, o.checked, o.note])).toEqual([
      [8, true, false, "Dono, Kasino"],
      [12, true, true, null],
    ]);
  });

  it("returns no external offers for stack segments and keeps restOffer inside a split part", () => {
    const stackRes = nameTargets({
      shots: SHOTS,
      segments: [seg(0, 4, "stack"), seg(4, 16, "face_crop")],
      part: { start: 0, end: 4 },
      at: 1,
      initial: [],
      isStack: true,
    });
    expect(stackRes).toEqual({ own: { start: 0, end: 4 }, offers: [] });

    const restRes = nameTargets({
      shots: [shot(0, 0, 10)],
      segments: [seg(0, 10, "face_crop")],
      part: { start: 2, end: 6 },
      at: 3,
      initial: [],
    });
    expect(restRes.own).toEqual({ start: 2, end: 6 });
    expect(restRes.offers[0]).toMatchObject({
      layoutLabel: "Sisa gambar ini",
      checked: false,
      note: null,
    });
  });
});
