import shapesTable from "../../../shared/shapes.json";

export const SHAPE_KINDS = [
  "rect",
  "ellipse",
  "line",
  "arrow",
  "check",
  "cross",
  "star",
] as const;

export type ShapeKind = (typeof SHAPE_KINDS)[number];

export const HOLLOW_KINDS = ["rect", "ellipse"] as const;

export interface ShapeDefault {
  w: number;
  h: number;
  fill: string | null;
  outline_color: string;
  outline_width: number;
}

export const SHAPE_DEFAULTS = shapesTable.defaults as Record<ShapeKind, ShapeDefault>;

export const SHAPE_LABELS: Record<ShapeKind, string> = {
  rect: "Kotak",
  ellipse: "Lingkaran",
  line: "Garis",
  arrow: "Panah",
  check: "Centang",
  cross: "Silang",
  star: "Bintang",
};

export type ShapeCommand =
  | ["m", number, number]
  | ["l", number, number]
  | ["b", number, number, number, number, number, number];

export type ShapeContour = ShapeCommand[];

const HOLLOW_SET = new Set<string>(HOLLOW_KINDS);

export function shapeContours(
  kind: ShapeKind,
  w: number,
  h: number,
  opts: { hollow: boolean; outlineWidth: number },
): ShapeContour[] {
  if (!SHAPE_KINDS.includes(kind)) {
    throw new Error(`Bentuk tidak dikenal: '${kind}'.`);
  }
  if (opts.hollow && !HOLLOW_SET.has(kind)) {
    throw new Error(`Bentuk '${kind}' tidak mendukung mode tanpa isi.`);
  }
  if (w < 1 || h < 1) {
    throw new Error("Ukuran bentuk harus positif.");
  }
  if (opts.outlineWidth < 0) {
    throw new Error("Tebal tepi tidak boleh negatif.");
  }

  const r = Math.round;
  const t = Math.trunc(opts.outlineWidth);
  const hasInner = opts.hollow && w - 2 * t > 0 && h - 2 * t > 0;

  if (kind === "rect" || kind === "line") {
    const outer: ShapeContour = [
      ["m", 0, 0],
      ["l", w, 0],
      ["l", w, h],
      ["l", 0, h],
    ];
    if (hasInner) {
      const inner: ShapeContour = [
        ["m", t, t],
        ["l", t, h - t],
        ["l", w - t, h - t],
        ["l", w - t, t],
      ];
      return [outer, inner];
    }
    return [outer];
  }

  if (kind === "ellipse") {
    const kappa = shapesTable.ellipse_kappa;
    const cx = w / 2;
    const cy = h / 2;
    const rx = w / 2;
    const ry = h / 2;
    const kx = rx * kappa;
    const ky = ry * kappa;
    const outer: ShapeContour = [
      ["m", r(cx), 0],
      ["b", r(cx + kx), 0, w, r(cy - ky), w, r(cy)],
      ["b", w, r(cy + ky), r(cx + kx), h, r(cx), h],
      ["b", r(cx - kx), h, 0, r(cy + ky), 0, r(cy)],
      ["b", 0, r(cy - ky), r(cx - kx), 0, r(cx), 0],
    ];
    if (hasInner) {
      const rxIn = rx - t;
      const ryIn = ry - t;
      const kxIn = rxIn * kappa;
      const kyIn = ryIn * kappa;
      const inner: ShapeContour = [
        ["m", r(cx), t],
        ["b", r(cx - kxIn), t, t, r(cy - kyIn), t, r(cy)],
        ["b", t, r(cy + kyIn), r(cx - kxIn), h - t, r(cx), h - t],
        ["b", r(cx + kxIn), h - t, w - t, r(cy + kyIn), w - t, r(cy)],
        ["b", w - t, r(cy - kyIn), r(cx + kxIn), t, r(cx), t],
      ];
      return [outer, inner];
    }
    return [outer];
  }

  const pts = shapesTable.polygons[kind];
  const scaled = pts.map(([px, py]) => [r(px * w), r(py * h)] as const);
  const contour: ShapeContour = [["m", scaled[0][0], scaled[0][1]]];
  for (let i = 1; i < scaled.length; i += 1) {
    contour.push(["l", scaled[i][0], scaled[i][1]]);
  }
  return [contour];
}

export function svgPath(contours: ShapeContour[]): string {
  return contours
    .map((contour) => {
      const parts = contour.map((cmd) => {
        if (cmd[0] === "m") return `M ${cmd[1]} ${cmd[2]}`;
        if (cmd[0] === "l") return `L ${cmd[1]} ${cmd[2]}`;
        return `C ${cmd[1]} ${cmd[2]} ${cmd[3]} ${cmd[4]} ${cmd[5]} ${cmd[6]}`;
      });
      return `${parts.join(" ")} Z`;
    })
    .join(" ");
}

/** Legacy V13c/ASS arrow polygon matching backend ``_arrow_polygon(height)``. */
export function legacyArrowContours(height: number): {
  w: number;
  h: number;
  contours: ShapeContour[];
} {
  const h = Math.max(4, Math.round(height));
  const w = Math.max(4, Math.round(h * 1.2));
  const headX = Math.round(w * 0.52);
  const midY = Math.floor(h / 2);
  const shaftTop = Math.min(midY - 1, Math.round(h * 0.32));
  const shaftBot = Math.max(midY + 1, h - shaftTop);
  return {
    w,
    h,
    contours: [
      [
        ["m", 0, shaftTop],
        ["l", headX, shaftTop],
        ["l", headX, 0],
        ["l", w, midY],
        ["l", headX, h],
        ["l", headX, shaftBot],
        ["l", 0, shaftBot],
      ],
    ],
  };
}
