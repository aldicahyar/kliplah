import { areaCut, type PixelBox, type SourceSize } from "../../lib/framing";
import { MIN_PEOPLE, personCrop, splitParts, type SplitPerson } from "../../lib/peopleSplit";
import type { OutputCanvas } from "../canvas";

/** A video frame or still; `width` and `height` are its own pixels, which may be fewer than the source has. */
export interface SplitPicture {
  source: CanvasImageSource;
  width: number;
  height: number;
}

type SplitCtx = Pick<CanvasRenderingContext2D, "drawImage"> &
  Partial<Pick<CanvasRenderingContext2D, "save" | "restore" | "filter" | "beginPath" | "rect" | "clip">>;

function cutFor(
  person: SplitPerson,
  idx: number,
  slotCount: number,
  src: SourceSize,
  canvas: OutputCanvas,
): { part: PixelBox; crop: PixelBox; box: PixelBox } {
  const part = splitParts(slotCount, canvas)[idx];
  if (!canvas.full) {
    return { part, crop: personCrop(person, part, src), box: { x: 0, y: 0, width: part.width, height: part.height } };
  }
  const fullPart = splitParts(slotCount, canvas.full)[idx];
  const cut = areaCut(
    personCrop(person, fullPart, src),
    { x: 0, y: 0, width: src.width, height: src.height },
    { width: part.width, height: part.height },
  );
  return { part, crop: cut.crop, box: cut.box };
}

/**
 * Draw the people of a split part over the whole `target`. Crops are worked out at the size of the source and then
 * scaled to the picture, so that the small editor video shows what the render cuts out.
 */
export function drawPeopleSplit(
  ctx: SplitCtx,
  picture: SplitPicture,
  people: SplitPerson[],
  src: SourceSize,
  canvas: OutputCanvas,
  target: SourceSize,
): void {
  const toPictureX = picture.width / src.width;
  const toPictureY = picture.height / src.height;
  const toTargetX = target.width / canvas.width;
  const toTargetY = target.height / canvas.height;
  // While only one person is picked, the other part stays empty.
  const slotCount = Math.max(MIN_PEOPLE, people.length);
  people.forEach((person, i) => {
    const { part, crop, box } = cutFor(person, i, slotCount, src, canvas);
    // Whole pixels: a part that ends inside one leaves a seam.
    const left = Math.round(part.x * toTargetX);
    const top = Math.round(part.y * toTargetY);
    const partW = Math.round((part.x + part.width) * toTargetX) - left;
    const partH = Math.round((part.y + part.height) * toTargetY) - top;
    if (box.width < part.width) {
      const cover = Math.max(partW / crop.width, partH / crop.height);
      const bgW = crop.width * cover;
      const bgH = crop.height * cover;
      ctx.save?.();
      ctx.beginPath?.();
      ctx.rect?.(left, top, partW, partH);
      ctx.clip?.();
      if ("filter" in ctx) ctx.filter = "blur(8px) brightness(0.65)";
      ctx.drawImage(
        picture.source,
        crop.x * toPictureX,
        crop.y * toPictureY,
        crop.width * toPictureX,
        crop.height * toPictureY,
        left + (partW - bgW) / 2,
        top + (partH - bgH) / 2,
        bgW,
        bgH,
      );
      ctx.restore?.();
    }
    const dstLeft = Math.round((part.x + box.x) * toTargetX);
    const dstTop = Math.round((part.y + box.y) * toTargetY);
    ctx.drawImage(
      picture.source,
      crop.x * toPictureX,
      crop.y * toPictureY,
      crop.width * toPictureX,
      crop.height * toPictureY,
      dstLeft,
      dstTop,
      Math.round((part.x + box.x + box.width) * toTargetX) - dstLeft,
      Math.round((part.y + box.y + box.height) * toTargetY) - dstTop,
    );
  });
}
