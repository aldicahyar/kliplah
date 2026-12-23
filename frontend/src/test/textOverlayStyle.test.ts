import { expect, it } from "vitest";
import {
  labelBox,
  labelBoxData,
  labelTextStyle,
  subtitleTextStyle,
} from "../editor/stage/textOverlayStyle";
import { previewStyleFromEffective } from "../lib/clipPreview";
import type { Overlay } from "../lib/overlayEdit";

it("subtitleTextStyle omits CSS background and outline when a filled vector box is active", () => {
  const boxed = subtitleTextStyle(
    previewStyleFromEffective({ subtitle: { box: { enabled: true, color: "#000000", opacity: 1 } } }),
  );
  expect(boxed).not.toHaveProperty("backgroundColor");
  expect(boxed).not.toHaveProperty("width");
  expect(boxed.textShadow).toBeUndefined();
});

it("defaultLabelBoxVisible returns default black 0.6 sharp box when box key is missing", () => {
  const box = labelBox({
    id: "l1",
    type: "label",
    start: 0,
    end: 3,
    x: 0.5,
    y: 0.5,
    rotation: 0,
    text: "Bawaan",
    style: {},
  });
  expect(box).toEqual({
    enabled: true,
    color: "#000000",
    opacity: 0.6,
    padding: 16,
    radius: 0,
    width: "text",
    filled: true,
    outlineWidth: 4,
  });
  expect(
    labelBox({
      id: "l2",
      type: "label",
      start: 0,
      end: 3,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      text: "Polos",
      style: { box: { enabled: false } },
    }),
  ).toBeNull();
});

it("labelBoxData forces text width and wraps long label text", () => {
  const data = labelBoxData(
    {
      id: "l3",
      type: "label",
      start: 0,
      end: 3,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      text: "satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas",
      style: { size: 104, box: { enabled: true, width: "full", radius: 20 } },
    },
    "Montserrat ExtraBold",
    "id",
  );
  expect(data).not.toBeNull();
  expect(data?.box.width).toBe("text");
  expect(data?.wrappedText).toContain("\n");
  expect(data?.rects.length).toBeGreaterThanOrEqual(2);
});

function sampleLabel(boxEnabled: boolean): Overlay {
  return {
    id: "l4",
    type: "label",
    start: 0,
    end: 3,
    x: 0.75,
    y: 0.5,
    rotation: 0,
    text: "Promo spesial hari ini saja",
    style: { box: { enabled: boxEnabled } },
  };
}

it("boxed label keeps explicit rows without DOM wrapping", () => {
  // An absolute label only gets the width right of its x, so the DOM would wrap again without these.
  expect(labelTextStyle(sampleLabel(true), "Anton", 1)).toMatchObject({
    whiteSpace: "pre",
    maxWidth: "none",
    width: "max-content",
  });
});

it("unboxed label style unchanged", () => {
  const style = labelTextStyle(sampleLabel(false), "Anton", 1);
  expect(style).not.toHaveProperty("whiteSpace");
  expect(style).not.toHaveProperty("maxWidth");
  expect(style).not.toHaveProperty("width");
});
