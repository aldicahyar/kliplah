import sourceLabelTable from "../../../shared/source_label.json";
import type { OutputCanvas } from "../editor/canvas";
import type { BoxRect } from "../editor/textBox";
import { NAME_TABLE } from "./titlePanel";

export interface CornerInput {
  canvas: OutputCanvas;
  panelHeight: number;
  hasNames: boolean;
  titleBottom: number | null;
  sourceSize: readonly [number, number] | null;
  logoAnchor: string | null;
  logoHeight: number;
}

export interface CornerPlaces {
  logoTop: number;
  source: readonly [number, number] | null;
  firstNameMinY: number;
}

const LOGO_MARGIN_PX = 48;
const GAP_PX = NAME_TABLE.gap_px;
const NAME_MARGIN_PCT = NAME_TABLE.margin_pct;
const MIN_SOURCE_MARGIN_PCT = sourceLabelTable.min_margin_pct;

/** Mirrors `corner_places` in backend/app/domain/corner_places.py; shared cases keep both equal. */
export function cornerPlaces(info: CornerInput): CornerPlaces {
  if (info.panelHeight === 0 && !info.hasNames) {
    return { logoTop: 0, source: null, firstNameMinY: 0 };
  }
  const { canvas } = info;
  const logoTop = info.panelHeight;
  const areaH = canvas.height - info.panelHeight;
  const safe = canvas.safeAreaPct;

  const leftLogoBottom =
    info.logoAnchor === "top-left" && info.logoHeight > 0
      ? logoTop + LOGO_MARGIN_PX + info.logoHeight
      : null;
  const rightLogoBottom =
    info.logoAnchor === "top-right" && info.logoHeight > 0
      ? logoTop + LOGO_MARGIN_PX + info.logoHeight
      : null;

  let source: readonly [number, number] | null = null;
  let leftSourceBottom: number | null = null;
  if (info.sourceSize !== null) {
    const [srcW, srcH] = info.sourceSize;
    if (info.panelHeight > 0) {
      const rightMargin = (canvas.width * Math.max(safe.right, MIN_SOURCE_MARGIN_PCT)) / 100;
      const srcX = Math.max(0, canvas.width - rightMargin - srcW);
      let srcY = info.panelHeight + (areaH * NAME_MARGIN_PCT) / 100;
      if (rightLogoBottom !== null) srcY = Math.max(srcY, rightLogoBottom + GAP_PX);
      source = [srcX, srcY];
    } else {
      const leftMargin = (canvas.width * Math.max(safe.left, MIN_SOURCE_MARGIN_PCT)) / 100;
      let srcY = (canvas.height * safe.top) / 100;
      if (leftLogoBottom !== null) srcY = Math.max(srcY, leftLogoBottom + GAP_PX);
      source = [leftMargin, srcY];
      leftSourceBottom = srcY + srcH;
    }
  }

  let firstNameMinY = info.panelHeight + (areaH * NAME_MARGIN_PCT) / 100;
  if (leftLogoBottom !== null) firstNameMinY = Math.max(firstNameMinY, leftLogoBottom + GAP_PX);
  if (leftSourceBottom !== null) firstNameMinY = Math.max(firstNameMinY, leftSourceBottom + GAP_PX);
  if (info.panelHeight === 0 && info.titleBottom !== null) {
    firstNameMinY = Math.max(firstNameMinY, info.titleBottom + GAP_PX);
  }
  return { logoTop, source, firstNameMinY };
}

/**
 * Top of the top-most names: below the automatic source label when any of `labels` would meet it.
 * Mirrors `name_floor` in backend/app/domain/corner_places.py; shared cases keep both equal.
 */
export function nameFloor(
  places: CornerPlaces,
  sourceSize: readonly [number, number] | null,
  labels: ReadonlyArray<BoxRect>,
): number {
  const floor = places.firstNameMinY;
  if (places.source === null || sourceSize === null) return floor;
  const [srcX, srcY] = places.source;
  const [srcW, srcH] = sourceSize;
  const meetsSource = labels.some(
    (rect) =>
      rect.x < srcX + srcW + GAP_PX &&
      rect.x + rect.w + GAP_PX > srcX &&
      rect.y < srcY + srcH + GAP_PX &&
      rect.y + rect.h + GAP_PX > srcY,
  );
  return meetsSource ? Math.max(floor, srcY + srcH + GAP_PX) : floor;
}
