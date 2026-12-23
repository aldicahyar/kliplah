import { expect, it } from "vitest";
import {
  boxOverlayStyle,
  boxPaddingXPx,
  boxPlacement,
  subtitleTextStyle,
} from "../editor/stage/textOverlayStyle";
import { previewStyleFromEffective } from "../lib/clipPreview";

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

it("subtitleTextStyle fits the box to the text, as the render does", () => {
  const boxed = subtitleTextStyle(
    previewStyleFromEffective({ subtitle: { box: { enabled: true, color: "#000000", opacity: 1 } } }),
  );
  expect(boxed).toMatchObject({ width: "fit-content", marginInline: "auto" });
  expect(subtitleTextStyle(previewStyleFromEffective({ subtitle: {} }))).not.toHaveProperty("width");
});
