import { describe, expect, it } from "vitest";
import canvasCases from "../../../shared/canvas_cases.json";
import limits from "../../../shared/people_split.json";
import { canvasFor, isWideCanvas, pictureCanvas } from "../editor/canvas";
import {
  MAX_PEOPLE,
  MIN_PEOPLE,
  ZOOM_LIMITS,
  panPerson,
  partIndexAt,
  nudgePerson,
  personAt,
  personCrop,
  personCuts,
  readPeople,
  sameNames,
  samePeople,
  splitParts,
  zoomPerson,
} from "../lib/peopleSplit";

const HD = { width: 1920, height: 1080 };
const TALL = canvasFor("9:16");
const WIDE = canvasFor("16:9");
const [TOP] = splitParts(2, TALL);
const THIRD = splitParts(3, TALL)[0];

describe("lib/peopleSplit geometry", () => {
  it("matches every shared case exactly", () => {
    expect(canvasCases.people_split).toHaveLength(48);
    for (const row of canvasCases.people_split) {
      const src = { width: row.src_w, height: row.src_h };
      const parts = splitParts(row.people.length, canvasFor(row.aspect));
      const got = row.people.map((person, i) => {
        const crop = personCrop(person, parts[i], src);
        return {
          part: [parts[i].x, parts[i].y, parts[i].width, parts[i].height],
          crop: [crop.x, crop.y, crop.width, crop.height],
        };
      });
      expect(got, `${row.aspect} ${row.src_w}x${row.src_h}`).toEqual(row.expected);
    }
  });

  it("uses the limits of the shared table", () => {
    expect({ min_people: MIN_PEOPLE, max_people: MAX_PEOPLE, zoom: [...ZOOM_LIMITS] }).toEqual(limits);
  });

  it("finds the part under a canvas point", () => {
    expect(partIndexAt(500, 959, 2, TALL)).toBe(0);
    expect(partIndexAt(500, 960, 2, TALL)).toBe(1);
    expect(partIndexAt(1500, 20, 3, WIDE)).toBe(2);
    expect(partIndexAt(-5, 5000, 3, TALL)).toBe(2);
  });
});

describe("lib/peopleSplit readPeople", () => {
  const two = [{ x: 0.2, y: 0.4, zoom: 2 }, { x: 0.8, y: 0.4, zoom: 1 }];

  it("returns valid people unchanged", () => {
    expect(readPeople({ people: two })).toEqual(two);
  });

  it.each([
    [{}],
    [{ people: "dua" }],
    [{ people: [two[0]] }],
    [{ people: [...two, ...two] }],
    [{ people: [two[0], null] }],
    [{ people: [two[0], { x: "0.5", y: 0.5, zoom: 1 }] }],
    [{ people: [two[0], { x: 1.2, y: 0.5, zoom: 1 }] }],
    [{ people: [two[0], { x: 0.5, y: 0.5, zoom: 9 }] }],
    [{ people: [two[0], { x: Number.NaN, y: 0.5, zoom: 1 }] }],
  ])("gives no people for damaged data %#", (params) => {
    expect(readPeople(params)).toEqual([]);
  });

  it("compares people with a tolerance", () => {
    const almost = [{ ...two[0], x: 0.2004 }, two[1]];
    expect(samePeople(two, almost)).toBe(false);
    expect(samePeople(two, almost, 0.0005)).toBe(true);
    expect(samePeople(two, [two[1], two[0]], 0.0005)).toBe(false);
    expect(samePeople(two, [...two, two[0]], 0.0005)).toBe(false);
  });
});

describe("lib/peopleSplit from a click or a face", () => {
  const face = (x: number, y: number, h: number) => ({ x0: x - 0.02, y0: y - h / 2, x1: x + 0.02, y1: y + h / 2 });

  it("makes the face about a third of the part, a little above the middle", () => {
    // 1080 px of picture at zoom 1: a face of 0.2 needs 0.588 of the height, zoom 1.7.
    const person = personAt({ x: 0.1, y: 0.9 }, face(0.5, 0.5, 0.2), 2, TOP, HD);
    expect(person.zoom).toBe(1.7);
    const crop = personCrop(person, TOP, HD);
    expect((0.2 * HD.height) / crop.height).toBeCloseTo(0.34, 2);
    expect((0.5 * HD.height - crop.y) / crop.height).toBeCloseTo(0.42, 2);
    expect((0.5 * HD.width - crop.x) / crop.width).toBeCloseTo(0.5, 2);
  });

  it("does not enlarge a small face beyond the face layout", () => {
    expect(personAt({ x: 0.5, y: 0.5 }, face(0.5, 0.5, 0.03), 2, TOP, HD).zoom).toBe(2);
    expect(personAt({ x: 0.5, y: 0.5 }, face(0.5, 0.5, 0.03), 3, THIRD, HD).zoom).toBe(3);
    const wide = splitParts(2, WIDE)[0];
    expect(personAt({ x: 0.5, y: 0.5 }, face(0.5, 0.5, 0.03), 2, wide, HD).zoom).toBe(1.78);
  });

  it("starts at a fixed size without a face, within the same limit", () => {
    expect(personAt({ x: 0.5, y: 0.5 }, null, 2, TOP, HD).zoom).toBe(1.5);
    expect(personAt({ x: 0.5, y: 0.5 }, null, 3, THIRD, HD).zoom).toBe(2.5);
    expect(personAt({ x: 0.5, y: 0.5 }, null, 3, splitParts(3, WIDE)[0], HD).zoom).toBe(1.78);
  });

  it("keeps the crop of someone at the edge inside the picture", () => {
    const person = personAt({ x: 1, y: 0 }, null, 2, TOP, HD);
    const crop = personCrop(person, TOP, HD);
    expect(crop.x + crop.width).toBe(HD.width);
    expect(crop.y).toBe(0);
  });

  it("still shows a face near the edge once the clip gets another ratio", () => {
    const edge = face(0.147, 0.4, 0.16);
    const person = personAt({ x: 0.147, y: 0.4 }, edge, 3, THIRD, HD);
    const narrow = personCrop(zoomPerson(person, person.zoom), splitParts(3, WIDE)[0], HD);
    expect(narrow.x).toBeLessThanOrEqual(edge.x0 * HD.width);
    expect(narrow.x + narrow.width).toBeGreaterThanOrEqual(edge.x1 * HD.width);
  });
});

describe("lib/peopleSplit changes", () => {
  const middle = { x: 0.5, y: 0.5, zoom: 2 };

  it("moves the picture along with the pointer", () => {
    // The 608 px wide crop fills 1080 px: 108 px to the right shows 60.8 source px further left.
    const next = panPerson(middle, 108, 0, TOP, HD);
    expect(next).toEqual({ x: 0.4683, y: 0.5, zoom: 2 });
    expect(panPerson(middle, 0, 96, TOP, HD).y).toBe(0.45);
  });

  it("stops at the edge and turns round at once", () => {
    const edge = panPerson(middle, 99999, 0, TOP, HD);
    expect(personCrop(edge, TOP, HD).x).toBe(0);
    expect(panPerson({ ...middle, x: 0 }, -108, 0, TOP, HD).x).toBeGreaterThan(edge.x);
  });

  it("zooms within the limits and stays inside the picture", () => {
    expect(zoomPerson(middle, 9).zoom).toBe(6);
    expect(zoomPerson(middle, 0.2).zoom).toBe(1);
    expect(zoomPerson(middle, 2.345).zoom).toBe(2.35);
    const wider = zoomPerson({ x: 0.95, y: 0.95, zoom: 6 }, 1.5);
    const crop = personCrop(wider, TOP, HD);
    expect(crop.x + crop.width).toBe(HD.width);
    expect(crop.y + crop.height).toBe(HD.height);
  });

  it("nudges from where the crop is shown, also when its middle lies nearer the edge", () => {
    const shown = nudgePerson({ x: 0, y: 0.5, zoom: 2 }, 0, 0, TOP, HD);
    expect(nudgePerson({ x: 0, y: 0.5, zoom: 2 }, 0.01, 0, TOP, HD).x).toBeCloseTo(shown.x + 0.01, 4);
  });

  it("keeps optional names in readPeople, ignores them in samePeople, and compares them in sameNames", () => {
    const a = readPeople({
      people: [
        { x: 0.2, y: 0.5, zoom: 1.5, name: "Budi", role: "Host" },
        { x: 0.8, y: 0.5, zoom: 1.5, name: "Rina" },
      ],
    });
    const b = readPeople({
      people: [
        { x: 0.2, y: 0.5, zoom: 1.5, name: "Ani" },
        { x: 0.8, y: 0.5, zoom: 1.5, name: "Rina" },
      ],
    });
    expect(a[0]).toEqual({ x: 0.2, y: 0.5, zoom: 1.5, name: "Budi", role: "Host" });
    expect(samePeople(a, b)).toBe(true);
    expect(sameNames(a, b)).toBe(false);
    expect(sameNames(a, a)).toBe(true);
  });

  it("computes personCuts under a panel while preserving canvas orientation", () => {
    const area = pictureCanvas(canvasFor("1:1"), 280);
    expect(isWideCanvas(area)).toBe(false);
    const cuts = personCuts(
      [{ x: 0.25, y: 0.5, zoom: 1 }, { x: 0.75, y: 0.5, zoom: 1 }],
      HD,
      area,
    );
    expect(cuts[0].part).toEqual({ x: 0, y: 0, width: 1080, height: 400 });
    expect(cuts[1].part).toEqual({ x: 0, y: 400, width: 1080, height: 400 });
    expect(cuts[0].box.width).toBeLessThanOrEqual(1080);
    expect(cuts[0].crop.height).toBe(personCrop({ x: 0.25, y: 0.5, zoom: 1 }, splitParts(2, canvasFor("1:1"))[0], HD).height);
  });
});
