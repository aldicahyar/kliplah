import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { canvasFor } from "../editor/canvas";
import { faceAt } from "../editor/split/splitDraft";
import { useSplitDraft } from "../editor/split/useSplitDraft";
import { personAt, splitParts, type FaceBox, type SplitPerson } from "../lib/peopleSplit";

const HD = { width: 1920, height: 1080 };
const TALL = canvasFor("9:16");
const face = (x: number, y = 0.4): FaceBox => ({ x0: x - 0.025, y0: y - 0.06, x1: x + 0.025, y1: y + 0.06 });
const LEFT = face(0.2);
const MIDDLE = face(0.5);
const RIGHT = face(0.8);
const FACES = [LEFT, MIDDLE, RIGHT];
const at = (x: number, y = 0.4) => ({ x, y });

function setup(initial: SplitPerson[] = [], faces: FaceBox[] = FACES) {
  const hook = renderHook((props: { faces: FaceBox[] }) =>
    useSplitDraft({ initial, src: HD, canvas: TALL, faces: props.faces }), { initialProps: { faces } });
  return { ...hook, draft: () => hook.result.current };
}

/** What a fresh pick gives when `count` people share the screen. */
const fresh = (x: number, box: FaceBox | null, count: number, index = 0) =>
  personAt(at(x), box, count, splitParts(count, TALL)[index], HD);

describe("editor/split/splitDraft faceAt", () => {
  const near = (x: number, y: number) => faceAt({ x, y }, FACES, HD);

  it("reaches one face width to the sides, half a height up and three heights down", () => {
    expect(near(0.2, 0.4)).toBe(0);
    expect(near(0.13, 0.4)).toBe(0);
    expect(near(0.12, 0.4)).toBeNull();
    expect(near(0.27, 0.4)).toBe(0);
    expect(near(0.2, 0.29)).toBe(0);
    expect(near(0.2, 0.27)).toBeNull();
    expect(near(0.2, 0.81)).toBe(0);
    expect(near(0.2, 0.83)).toBeNull();
  });

  it("no longer reaches sideways once the person is picked, so that a neighbour can be added", () => {
    const picked = (x: number, y: number) => faceAt({ x, y }, FACES, HD, [0, null, null]);
    expect(picked(0.16, 0.4)).toBeNull();
    expect(picked(0.2, 0.7)).toBe(0);
    expect(picked(0.44, 0.4)).toBe(1);
  });

  it("takes the face whose middle is nearest when several are close", () => {
    const pair = [face(0.45), face(0.52)];
    expect(faceAt(at(0.48), pair, HD)).toBe(0);
    expect(faceAt(at(0.49), pair, HD)).toBe(1);
  });
});

describe("editor/split/useSplitDraft", () => {
  it("adds people in the order of the clicks, and selects the newest", () => {
    const { draft } = setup();
    expect(draft().message).toBe("Pilih minimal 2 orang.");
    act(() => draft().add(at(0.8), RIGHT));
    act(() => draft().add(at(0.2), LEFT));
    expect(draft().people).toEqual([fresh(0.8, RIGHT, 2), fresh(0.2, LEFT, 2, 1)]);
    expect(draft().selected).toBe(1);
    expect(draft().message).toBeNull();
  });

  it("works people out anew for three, except an enlargement the user chose", () => {
    const { draft } = setup();
    act(() => draft().add(at(0.35), null));
    act(() => draft().add(at(0.65), null));
    act(() => draft().zoom(0, 1.9));
    act(() => draft().add(at(0.5), MIDDLE));
    expect(draft().people.map((p) => p.zoom)).toEqual([1.9, 2.5, fresh(0.5, MIDDLE, 3, 2).zoom]);
    expect(draft().people[1]).toEqual(fresh(0.65, null, 3, 1));
  });

  it("keeps the place of someone who was moved when their size is worked out anew", () => {
    const { draft } = setup();
    act(() => draft().add(at(0.35), null));
    act(() => draft().place(0, 0.5, 0.5));
    act(() => draft().add(at(0.7), null));
    act(() => draft().add(at(0.2), LEFT));
    expect(draft().people[0]).toEqual({ x: 0.5, y: 0.5, zoom: 2.5 });
  });

  it("refuses a fourth person until one is removed", () => {
    const { draft } = setup();
    for (const [x, box] of [[0.2, LEFT], [0.5, MIDDLE], [0.8, RIGHT]] as const) act(() => draft().add(at(x), box));
    const before = draft().people;
    act(() => draft().add(at(0.35), null));
    expect(draft().people).toBe(before);
    expect(draft().message).toBe("Paling banyak 3 orang. Hapus satu dulu.");
    act(() => draft().remove(0));
    expect(draft().message).toBeNull();
    expect(draft().people).toEqual([fresh(0.5, MIDDLE, 2), fresh(0.8, RIGHT, 2, 1)]);
  });

  it("selects a found person who was chosen before instead of adding them twice", () => {
    const { draft } = setup();
    act(() => draft().add(at(0.2), LEFT));
    act(() => draft().add(at(0.8), RIGHT));
    act(() => draft().add(at(0.21), LEFT));
    expect(draft().people).toHaveLength(2);
    expect(draft().selected).toBe(0);
    expect(draft().taken).toEqual([0, null, 1]);
  });

  it("does not change people when faces are found late, and knows who they are", () => {
    const { draft, rerender } = setup([], []);
    act(() => draft().add(at(0.21), null));
    const before = draft().people;
    rerender({ faces: FACES });
    expect(draft().people).toBe(before);
    expect(draft().taken).toEqual([0, null, null]);
    act(() => draft().add(at(0.2), LEFT));
    expect(draft().people).toHaveLength(1);
  });

  it("opens with the saved people, as they are", () => {
    const saved = [fresh(0.2, LEFT, 2), { ...fresh(0.8, RIGHT, 2, 1), zoom: 1.23 }];
    const { draft } = setup(saved);
    expect(draft().people).toEqual(saved);
    expect(draft().taken).toEqual([0, null, 1]);
    act(() => draft().add(at(0.5), MIDDLE));
    expect(draft().people.slice(0, 2).map((p) => p.zoom)).toEqual([saved[0].zoom, 1.23]);
  });

  it("moves, enlarges and reorders", () => {
    const { draft } = setup();
    act(() => draft().add(at(0.35), null));
    act(() => draft().add(at(0.65), null));
    const [first, second] = draft().people;
    act(() => draft().pan(0, 0.05, -0.01));
    expect(draft().people[0].x).toBeCloseTo(first.x + 0.05, 4);
    expect(draft().people[0].y).toBeCloseTo(first.y - 0.01, 4);
    act(() => draft().pan(0, -5, 0));
    const atEdge = draft().people[0];
    expect(atEdge.x).toBeGreaterThan(0);
    act(() => draft().move(1, 0));
    expect(draft().people).toEqual([second, atEdge]);
    expect(draft().selected).toBe(0);
    act(() => draft().move(0, -1));
    expect(draft().people).toEqual([second, atEdge]);
    act(() => draft().select(1));
    expect(draft().selected).toBe(1);
    expect(new Set(draft().ids).size).toBe(2);
  });
});
