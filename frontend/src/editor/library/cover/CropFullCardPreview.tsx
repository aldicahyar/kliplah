import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { canvasFor } from "../../canvas";
import { computeContainLayout, type CanvasSize, type CropRect } from "../../cover/freeCrop";
import { CONTAIN_BG_BRIGHTNESS, cropImagePlacementStyle } from "./CoverCropPreview";

const PREVIEW_DEBOUNCE_MS = 300;
const CARD_MAX_WIDTH_PX = 164;
const CARD_MAX_HEIGHT_PX = 220;
const CONTAIN_BG_BLUR_PX = 14;
const CONTAIN_BG_OVERSCAN = 1.08;
const MIN_SHARE_EPS = 0.001;
const DEFAULT_PREVIEW_ERROR = "Pratinjau kartu gagal dimuat.";

export interface CropServerPreviewState {
  url: string | null;
  loading: boolean;
  error: string | null;
  request: (run: (signal: AbortSignal) => Promise<string>, immediate?: boolean) => void;
  reset: () => void;
}

/** Debounced server preview sync for `needs_person` presets with stale-response cancellation. */
export function useCropServerPreview(): CropServerPreviewState {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const tokenRef = useRef(0);

  const clearPending = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => () => {
    tokenRef.current += 1;
    clearPending();
  }, [clearPending]);

  const reset = useCallback(() => {
    tokenRef.current += 1;
    clearPending();
    setUrl(null);
    setLoading(false);
    setError(null);
  }, [clearPending]);

  const request = useCallback((run: (signal: AbortSignal) => Promise<string>, immediate = false) => {
    tokenRef.current += 1;
    const token = tokenRef.current;
    clearPending();
    setLoading(true);
    setError(null);

    const execute = () => {
      timerRef.current = null;
      const controller = new AbortController();
      abortRef.current = controller;
      void run(controller.signal)
        .then((nextUrl) => {
          if (controller.signal.aborted || tokenRef.current !== token) return;
          abortRef.current = null;
          setUrl(nextUrl);
          setLoading(false);
        })
        .catch((err) => {
          if (controller.signal.aborted || tokenRef.current !== token) return;
          abortRef.current = null;
          setLoading(false);
          setError(err instanceof Error && err.message ? err.message : DEFAULT_PREVIEW_ERROR);
        });
    };

    if (immediate) execute();
    else timerRef.current = setTimeout(execute, PREVIEW_DEBOUNCE_MS);
  }, [clearPending]);

  return { url, loading, error, request, reset };
}

export interface CropFullCardPreviewProps {
  aspect: string;
  sourceUrl: string;
  sourceSize: CanvasSize;
  crop: CropRect;
  titleText: string;
  smallText?: string;
  color?: string | null;
  accentColor?: string | null;
  fontFamily?: string | null;
  dimPct?: number;
  uppercase?: boolean;
  needsPerson?: boolean;
  serverPreviewUrl?: string | null;
  serverLoading?: boolean;
  serverError?: string | null;
}

function safePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Live full-card/cover mock for standard presets, or server-rendered card preview for `needs_person` presets. */
export function CropFullCardPreview({
  aspect,
  sourceUrl,
  sourceSize,
  crop,
  titleText,
  smallText = "",
  color,
  accentColor,
  fontFamily,
  dimPct = 25,
  uppercase = true,
  needsPerson = false,
  serverPreviewUrl = null,
  serverLoading = false,
  serverError = null,
}: CropFullCardPreviewProps) {
  const canvas = canvasFor(aspect);
  const canvasAspect = safePositive(canvas.width / canvas.height, 9 / 16);
  const maxWidthPx = Math.round(Math.min(CARD_MAX_WIDTH_PX, CARD_MAX_HEIGHT_PX * canvasAspect));
  const safeW = safePositive(sourceSize.width, 1);
  const safeH = safePositive(sourceSize.height, 1);
  const cropW = Math.max(MIN_SHARE_EPS * safeW, (crop.x1 - crop.x0) * safeW);
  const cropH = Math.max(MIN_SHARE_EPS * safeH, (crop.y1 - crop.y0) * safeH);
  const layout = computeContainLayout(cropW, cropH, canvas.width, canvas.height);
  const imgStyle = cropImagePlacementStyle(crop);

  const bgStyle: CSSProperties = {
    left: `${(((canvas.width - layout.fullW) / 2) / canvas.width) * 100}%`,
    top: `${(((canvas.height - layout.fullH) / 2) / canvas.height) * 100}%`,
    width: `${(layout.fullW / canvas.width) * 100}%`,
    height: `${(layout.fullH / canvas.height) * 100}%`,
    filter: `blur(${CONTAIN_BG_BLUR_PX}px) brightness(${CONTAIN_BG_BRIGHTNESS})`,
    transform: `scale(${CONTAIN_BG_OVERSCAN})`,
  };
  const fgStyle: CSSProperties = {
    left: `${(layout.offsetX / canvas.width) * 100}%`,
    top: `${(layout.offsetY / canvas.height) * 100}%`,
    width: `${(layout.drawW / canvas.width) * 100}%`,
    height: `${(layout.drawH / canvas.height) * 100}%`,
  };
  const displayTitle = (uppercase ? titleText.toUpperCase() : titleText).trim();
  const displaySmall = smallText.trim();
  const showServerImage = needsPerson && serverPreviewUrl !== null;

  return (
    <div className="cover-crop-card-mock-wrap">
      <div
        className="cover-crop-card-mock"
        style={{ aspectRatio: `${canvas.width} / ${canvas.height}`, maxWidth: `${maxWidthPx}px` }}
      >
        {showServerImage ? (
          <img className="cover-crop-card-server-img" src={serverPreviewUrl} alt="Pratinjau kartu penuh" draggable={false} />
        ) : (
          <>
            <div className="cover-crop-preview-bg" aria-hidden="true" style={bgStyle}>
              <img src={sourceUrl} alt="" draggable={false} style={imgStyle} />
            </div>
            <div className="cover-crop-preview-fg" aria-hidden="true" style={fgStyle}>
              <img src={sourceUrl} alt="" draggable={false} style={imgStyle} />
            </div>
            <div
              className="cover-crop-card-scrim"
              aria-hidden="true"
              style={{ opacity: Math.min(0.75, Math.max(0, dimPct / 100)) }}
            />
            {displayTitle || displaySmall ? (
              <div className="cover-crop-card-copy" aria-hidden="true">
                {displaySmall ? (
                  <span className="cover-crop-card-small" style={{ color: accentColor || "#ffd21f" }}>
                    {displaySmall}
                  </span>
                ) : null}
                {displayTitle ? (
                  <span
                    className="cover-crop-card-title"
                    style={{
                      color: color || "#f6f6ee",
                      fontFamily: fontFamily ? `"${fontFamily}", var(--font-display)` : undefined,
                    }}
                  >
                    {displayTitle}
                  </span>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
      {needsPerson && serverLoading ? (
        <p className="cover-status key-footnote" role="status">
          Menyusun pratinjau kartu...
        </p>
      ) : null}
      {needsPerson && serverError ? (
        <p className="editor-field-error cover-crop-card-err" role="alert">
          {serverError}
        </p>
      ) : null}
    </div>
  );
}
