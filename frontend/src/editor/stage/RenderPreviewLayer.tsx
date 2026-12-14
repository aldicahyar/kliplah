import { useCallback, useEffect, useRef } from "react";
import type { RenderPreviewView } from "./useRenderPreview";

export interface RenderPreviewLayerProps {
  view: RenderPreviewView;
}

export function RenderPreviewLayer({ view }: RenderPreviewLayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const syncPlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    try {
      video.currentTime = view.startAt;
    } catch {
      // ignore media errors in jsdom
    }
    void video.play?.()?.catch(() => {});
  }, [view.startAt]);

  useEffect(() => {
    if (!view.visible || !view.url) return;
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    if (video.readyState >= 1) {
      syncPlayback();
    }
  }, [view.visible, view.url, syncPlayback]);

  if (view.visible && view.url) {
    return (
      <div className="editor-render-preview" aria-hidden="true">
        <video
          ref={videoRef}
          className="editor-render-preview-video"
          src={view.url}
          muted
          playsInline
          preload="auto"
          onLoadedMetadata={syncPlayback}
        />
        <span className="editor-render-preview-badge">Hasil render</span>
      </div>
    );
  }

  if (view.progress !== null) {
    const pct = Math.max(4, Math.min(100, Math.round(view.progress * 100)));
    return (
      <div
        className="editor-render-preview-progress"
        role="progressbar"
        aria-label="Menyiapkan pratinjau hasil render"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(view.progress * 100)}
      >
        <div className="editor-render-preview-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    );
  }

  if (view.message) {
    return (
      <div className="editor-render-preview-error" role="status">
        {view.message}
      </div>
    );
  }

  return null;
}
