import type { CSSProperties } from "react";
import { computeContainLayout, type CanvasSize, type CropRect } from "../../cover/freeCrop";

/** Mirrors CONTAIN_BG_BRIGHTNESS in backend/app/domain/cover.py. */
export const CONTAIN_BG_BRIGHTNESS = 0.45;
const CONTAIN_BG_BLUR_PX = 18;
const CONTAIN_BG_OVERSCAN = 1.08;
const PREVIEW_MAX_WIDTH_PX = 240;
const PREVIEW_MAX_HEIGHT_PX = 220;
const SLOT_BASE_HEIGHT = 100;
const MIN_SHARE_EPS = 0.001;
const MIN_PIXEL_DIM = 1;

export interface CoverCropPreviewProps {
  sourceUrl: string;
  sourceSize: CanvasSize;
  crop: CropRect;
  slotAspect: number;
  label?: string;
}

function safePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Positions the source image inside a clipping box so only `crop` is visible without distortion. */
export function cropImagePlacementStyle(crop: CropRect): CSSProperties {
  const shareW = Math.max(MIN_SHARE_EPS, crop.x1 - crop.x0);
  const shareH = Math.max(MIN_SHARE_EPS, crop.y1 - crop.y0);
  return {
    width: `${(1 / shareW) * 100}%`,
    height: `${(1 / shareH) * 100}%`,
    left: `${(-crop.x0 / shareW) * 100}%`,
    top: `${(-crop.y0 / shareH) * 100}%`,
  };
}

function viewportBoxStyle(
  left: number,
  top: number,
  width: number,
  height: number,
  slotW: number,
  slotH: number,
): CSSProperties {
  return {
    left: `${(left / slotW) * 100}%`,
    top: `${(top / slotH) * 100}%`,
    width: `${(width / slotW) * 100}%`,
    height: `${(height / slotH) * 100}%`,
  };
}

function formatRatio(width: number, height: number): string {
  return (width / height).toFixed(2).replace(".", ",");
}

/** Live `Utuh + Blur` slot box showing the cropped foreground centered over a darkened blurred copy. */
export function CoverCropPreview({
  sourceUrl,
  sourceSize,
  crop,
  slotAspect,
  label = "Pratinjau hasil crop",
}: CoverCropPreviewProps) {
  const safeW = safePositive(sourceSize.width, 1);
  const safeH = safePositive(sourceSize.height, 1);
  const safeAspect = safePositive(slotAspect, 1);

  const cropW = Math.max(MIN_SHARE_EPS * safeW, (crop.x1 - crop.x0) * safeW);
  const cropH = Math.max(MIN_SHARE_EPS * safeH, (crop.y1 - crop.y0) * safeH);
  const pixelW = Math.max(MIN_PIXEL_DIM, Math.round(cropW));
  const pixelH = Math.max(MIN_PIXEL_DIM, Math.round(cropH));

  const slotH = SLOT_BASE_HEIGHT;
  const slotW = slotH * safeAspect;
  const layout = computeContainLayout(cropW, cropH, slotW, slotH);
  const maxWidthPx = Math.round(Math.min(PREVIEW_MAX_WIDTH_PX, PREVIEW_MAX_HEIGHT_PX * safeAspect));

  const imgStyle = cropImagePlacementStyle(crop);
  const bgStyle: CSSProperties = {
    ...viewportBoxStyle(
      (slotW - layout.fullW) / 2,
      (slotH - layout.fullH) / 2,
      layout.fullW,
      layout.fullH,
      slotW,
      slotH,
    ),
    filter: `blur(${CONTAIN_BG_BLUR_PX}px) brightness(${CONTAIN_BG_BRIGHTNESS})`,
    transform: `scale(${CONTAIN_BG_OVERSCAN})`,
  };
  const fgStyle = viewportBoxStyle(
    layout.offsetX,
    layout.offsetY,
    layout.drawW,
    layout.drawH,
    slotW,
    slotH,
  );

  return (
    <div className="cover-crop-preview">
      <div
        className="cover-crop-preview-slot"
        role="img"
        aria-label={label}
        style={{ aspectRatio: String(safeAspect), maxWidth: `${maxWidthPx}px` }}
      >
        <div className="cover-crop-preview-bg" aria-hidden="true" style={bgStyle}>
          <img src={sourceUrl} alt="" draggable={false} style={imgStyle} />
        </div>
        <div className="cover-crop-preview-fg" aria-hidden="true" style={fgStyle}>
          <img src={sourceUrl} alt="" draggable={false} style={imgStyle} />
        </div>
      </div>
      <div className="cover-crop-preview-meta tabular">
        <span>{`${pixelW}×${pixelH} px`}</span>
        <span>{`Rasio ${formatRatio(cropW, cropH)}:1`}</span>
      </div>
    </div>
  );
}
