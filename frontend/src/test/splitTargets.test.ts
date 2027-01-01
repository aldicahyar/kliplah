import { describe, expect, it } from "vitest";
import type { SplitShot } from "../api/split";
import { splitTargets } from "../editor/split/splitTargets";
import type { Layout, LayoutSegment } from "../lib/layoutEdit";

const TWO = [{ x: 0.25, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.4, zoom: 2 }];
const OTHER = [{ x: 0.3, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.4, zoom: 2 }];
const shot = (id: number, start: number, end: number, similar: number[] = []): SplitShot => ({
  id, start, end, similar, picture_url: `/gambar/${id}`,
});
const SHOTS = [shot(0, 0, 4, [4, 2]), shot(1, 4, 6), shot(2, 6, 10, [0]), shot(3, 10, 12), shot(4, 12, 20, [0])];
const seg = (start: number, end: number, layout: Layout, people?: typeof TWO): LayoutSegment => ({
  start, end, layout, params: people ? { people } : {}, piece_index: 0, user_override: false,
});
const WHOLE = [seg(0, 20, "fit_blur")];
const targets = (changes: Partial<Parameters<typeof splitTargets>[0]> = {}) =>
  splitTargets({ shots: SHOTS, segments: WHOLE, part: { start: 0, end: 20 }, at: 2, initial: [], ...changes });

describe("editor/split/splitTargets", () => {
  it("takes the camera picture at the chosen moment, within the part", () => {
    expect(targets().own).toEqual({ start: 0, end: 4 });
    expect(targets({ at: 4 }).own).toEqual({ start: 4, end: 6 });
    expect(targets({ part: { start: 1, end: 3 } }).own).toEqual({ start: 1, end: 3 });
    expect(targets({ at: 20 }).own).toEqual({ start: 12, end: 20 });
  });

  it("takes the whole part without a matching picture", () => {
    expect(targets({ shots: [], part: { start: 5, end: 9 } })).toEqual({ own: { start: 5, end: 9 }, offers: [] });
  });

  it("offers the similar pictures ticked, and the others unticked, in the order of the clip", () => {
    const { offers } = targets();
    expect(offers.map((o) => [o.at, o.similar, o.checked])).toEqual([
      [4, false, false], [6, true, true], [10, false, false], [12, true, true],
    ]);
    expect(offers[1]).toMatchObject({ ranges: [{ start: 6, end: 10 }], pictureUrl: "/gambar/2", layoutLabel: "Penuh (latar blur)" });
    expect(new Set(offers.map((o) => o.id)).size).toBe(4);
  });

  it("does not tick a picture that someone split in another way", () => {
    const segments = [seg(0, 6, "people_split", TWO), seg(6, 10, "people_split", OTHER), seg(10, 20, "people_split", TWO)];
    const ticked = (initial: typeof TWO) =>
      targets({ segments, part: { start: 0, end: 6 }, initial }).offers.filter((o) => o.similar).map((o) => o.checked);
    expect(ticked(TWO)).toEqual([false, true]);
    expect(ticked(TWO.map((p) => ({ ...p, x: p.x + 0.0004 })))).toEqual([false, true]);
    expect(ticked([])).toEqual([false, false]);
  });

  it("does not mind a split part that only touches the picture", () => {
    const segments = [seg(0, 6.05, "people_split", OTHER), seg(6.05, 20, "fit_blur")];
    expect(targets({ segments, part: { start: 0, end: 6.05 } }).offers[1]).toMatchObject({ at: 6, checked: true });
  });

  it("offers what is left of the same picture outside the part, unticked", () => {
    const { own, offers } = targets({ at: 15, part: { start: 14, end: 17 } });
    expect(own).toEqual({ start: 14, end: 17 });
    expect(offers.find((o) => o.at === 12)).toMatchObject({
      ranges: [{ start: 12, end: 14 }, { start: 17, end: 20 }],
      layoutLabel: "Sisa gambar ini", similar: true, checked: false,
    });
    expect(targets({ at: 15, part: { start: 12.1, end: 19.9 } }).offers.some((o) => o.at === 12)).toBe(false);
  });

  it("does not offer a picture that only shows parts with a second video", () => {
    const segments = [seg(0, 6, "fit_blur"), seg(6, 10, "stack"), seg(10, 20, "fit_blur")];
    expect(targets({ segments }).offers.map((o) => o.at)).toEqual([4, 10, 12]);
  });

  it("unchecks a split shot with the same crops but different names and shows them as note", () => {
    const namedA = [{ ...TWO[0], name: "Budi" }, { ...TWO[1], name: "Rina" }];
    const namedB = [{ ...TWO[0], name: "Dono" }, { ...TWO[1], name: "Kasino" }];
    const segments = [
      seg(0, 4, "people_split", namedA),
      seg(4, 12, "people_split", namedB),
      seg(12, 20, "people_split", namedA),
    ];
    const offers = targets({ segments, part: { start: 0, end: 4 }, initial: namedA }).offers.filter((o) => o.similar);
    expect(offers.map((o) => [o.at, o.checked, o.note])).toEqual([
      [6, false, "Dono, Kasino"],
      [12, true, null],
    ]);
  });
});
