import { expect, it } from "vitest";
import { nextGridIndex } from "../editor/picker/gridNavigation";

it.each([
  [0, "ArrowRight", 1],
  [2, "ArrowRight", 3],
  [6, "ArrowRight", 6],
  [1, "ArrowDown", 4],
  [5, "ArrowDown", 5],
  [0, "ArrowLeft", 0],
  [3, "ArrowLeft", 2],
  [4, "ArrowUp", 1],
  [1, "ArrowUp", 1],
  [3, "Home", 0],
  [3, "End", 6],
  [3, "Enter", null],
])("from tile %i, %s goes to %s in a 7-tile 3-column grid", (from, key, expected) => {
  expect(nextGridIndex(from, key, 7, 3)).toBe(expected);
});

it.each(["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"])(
  "returns null for %s when count is 0",
  (key) => {
    expect(nextGridIndex(0, key, 0, 3)).toBeNull();
  },
);
