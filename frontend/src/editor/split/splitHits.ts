import type { PixelBox } from "../../lib/framing";
import type { Point } from "../../lib/peopleSplit";

/** Share of a box around its middle where a click selects it; nearer its edge a click adds someone. */
const SELECT_SHARE = 0.5;

function contains(box: PixelBox, { x, y }: Point, share: number): boolean {
  return (
    Math.abs(x - (box.x + box.width / 2)) <= (box.width * share) / 2 &&
    Math.abs(y - (box.y + box.height / 2)) <= (box.height * share) / 2
  );
}

/** The box a press at `point` takes hold of: the selected one before the one on top. */
export function boxAt(point: Point, boxes: PixelBox[], selected: number | null): number | null {
  const hits = boxes.flatMap((box, i) => (contains(box, point, 1) ? [i] : []));
  if (selected !== null && hits.includes(selected)) return selected;
  return hits.pop() ?? null;
}

/** The box a click at `point` selects: of those hit near the middle, the one whose middle is nearest. */
export function boxToSelect(point: Point, boxes: PixelBox[]): number | null {
  const distance = (i: number) =>
    Math.hypot(point.x - (boxes[i].x + boxes[i].width / 2), point.y - (boxes[i].y + boxes[i].height / 2));
  const hits = boxes.flatMap((box, i) => (contains(box, point, SELECT_SHARE) ? [i] : []));
  return hits.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}
