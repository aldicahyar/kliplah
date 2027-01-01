import type { SourceSize } from "../../lib/framing";
import { MIN_PEOPLE, personCrop, splitParts, type SplitPerson } from "../../lib/peopleSplit";
import type { OutputCanvas } from "../canvas";

/** A video frame or still; `width` and `height` are its own pixels, which may be fewer than the source has. */
export interface SplitPicture {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/**
 * Draw the people of a split part over the whole `target`. Crops are worked out at the size of the source and then
 * scaled to the picture, so that the small editor video shows what the render cuts out.
 */
export function drawPeopleSplit(
  ctx: Pick<CanvasRenderingContext2D, "drawImage">,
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
  const parts = splitParts(Math.max(MIN_PEOPLE, people.length), canvas);
  people.forEach((person, i) => {
    const part = parts[i];
    const crop = personCrop(person, part, src);
    // Whole pixels: a part that ends inside one leaves a seam.
    const left = Math.round(part.x * toTargetX);
    const top = Math.round(part.y * toTargetY);
    ctx.drawImage(
      picture.source,
      crop.x * toPictureX,
      crop.y * toPictureY,
      crop.width * toPictureX,
      crop.height * toPictureY,
      left,
      top,
      Math.round((part.x + part.width) * toTargetX) - left,
      Math.round((part.y + part.height) * toTargetY) - top,
    );
  });
}
