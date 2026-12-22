import { expect, it } from "vitest";
import { boxOverlayStyle, boxPaddingXPx, boxPlacement } from "../editor/stage/textOverlayStyle";

it("boxPlacement mirrors stage rules", () => {
  expect(boxPlacement(true, false, false)).toEqual({ outer: true, inner: false });
  expect(boxPlacement(true, true, false)).toEqual({ outer: false, inner: true });
  expect(boxPlacement(true, true, true)).toEqual({ outer: true, inner: false });
  expect(boxPlacement(false, true, false)).toEqual({ outer: false, inner: false });
});

it("boxPaddingXPx is the side padding the box is drawn with", () => {
  const box = { enabled: true, color: "#000000", opacity: 1, padding: 20 };
  expect(boxOverlayStyle(box).padding).toBe(`7px ${boxPaddingXPx(box)}px`);
  expect(boxPaddingXPx({ ...box, padding: 0 })).toBe(4);
});
