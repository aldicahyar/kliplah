import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { emojiFileUrl, type Overlay, type StickerSource, type StickerStyle } from "../../lib/overlayEdit";
import { useOutputCanvas } from "../CanvasContext";
import { readStickerKeyframes, stickerState } from "../stickerKeyframes";
import { screenSpaceInnerStyle } from "./StageShape";

export interface StageStickerProps {
  overlay: Overlay;
  stageKey: string;
  outTime: number;
  reducedMotion: boolean;
  isSelected: boolean;
  previewVisible: boolean;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  children?: ReactNode;
}

function readStickerStyle(overlay: Overlay): StickerStyle {
  const s = (overlay.style ?? {}) as Partial<StickerStyle>;
  return {
    size: typeof s.size === "number" ? s.size : 160,
    opacity: typeof s.opacity === "number" ? s.opacity : 1,
    animation: s.animation ?? null,
  };
}

function stickerMediaInfo(source: StickerSource | null | undefined, size: number): {
  url: string;
  h: number;
  label: string;
} {
  if (!source) {
    return { url: "", h: size, label: "Stiker" };
  }
  if (source.kind === "emoji") {
    const aspect = typeof source.aspect === "number" && source.aspect > 0 ? source.aspect : 1;
    return {
      url: emojiFileUrl(source.emoji),
      h: Math.max(1, Math.round(size / aspect)),
      label: `Stiker ${source.emoji}`,
    };
  }
  const aspect = typeof source.aspect === "number" && source.aspect > 0 ? source.aspect : 1;
  return {
    url: `/api/assets/${encodeURIComponent(source.asset_id)}/file`,
    h: Math.max(1, Math.round(size / aspect)),
    label: "Gambar stiker",
  };
}

export function StageSticker({
  overlay,
  stageKey,
  outTime,
  reducedMotion,
  isSelected,
  previewVisible,
  onKeyDown,
  children,
}: StageStickerProps) {
  const outputCanvas = useOutputCanvas();
  const st = readStickerStyle(overlay);
  const hasKf = readStickerKeyframes(overlay).length > 0;
  // Keyframe motion is video content, so skipAnimation keeps keyframes active under reduced-motion.
  const kfVisual = hasKf ? stickerState(overlay, outTime, { skipAnimation: true }, outputCanvas) : null;
  const drawX = kfVisual ? kfVisual.cxPx / outputCanvas.width : overlay.x;
  const drawY = kfVisual ? kfVisual.cyPx / outputCanvas.height : overlay.y;
  const drawSize = kfVisual ? kfVisual.sizePx : st.size;
  const drawOpacity = kfVisual ? kfVisual.opacity : st.opacity;
  const { url, h, label } = stickerMediaInfo(overlay.source, drawSize);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  useEffect(() => {
    if (brokenUrl && brokenUrl !== url) setBrokenUrl(null);
  }, [brokenUrl, url]);
  const broken = !url || brokenUrl === url;

  const inType = st.animation?.in ?? "none";
  const outType = st.animation?.out ?? "none";
  const innerStyle = screenSpaceInnerStyle(
    overlay.rotation,
    drawOpacity,
    inType,
    outType,
    outTime - overlay.start,
    overlay.end - overlay.start,
    reducedMotion,
    outputCanvas,
  );

  return (
    <div
      role="group"
      tabIndex={0}
      aria-label={label}
      data-stage-key={stageKey}
      className={`editor-stage-sticker editor-stage-el${
        isSelected && !previewVisible ? " is-selected" : ""
      }`}
      style={{
        left: `${drawX * 100}%`,
        top: `${drawY * 100}%`,
        width: `${(drawSize / outputCanvas.width) * 100}%`,
        height: `${(h / outputCanvas.height) * 100}%`,
        transform: `translate(-50%, -50%) rotate(${-overlay.rotation}deg)`,
      }}
      onKeyDown={onKeyDown}
    >
      <div className="editor-stage-sticker-inner" style={innerStyle}>
        {broken ? (
          <div className="editor-stage-sticker-broken">Gambar tidak ditemukan</div>
        ) : (
          <img
            src={url}
            alt={label}
            className="editor-stage-sticker-img"
            draggable={false}
            onError={() => setBrokenUrl(url)}
          />
        )}
      </div>
      {children}
    </div>
  );
}
