import type { PreviewStageFx } from "../effectPreview";

export interface EffectFxLayerProps {
  preview: PreviewStageFx | null;
  activeGlitch: number;
  reducedMotion: boolean;
}

/**
 * Renders lightweight glitch feedback and transient preview badge/progress overlays on the stage.
 */
export function EffectFxLayer({ preview, activeGlitch, reducedMotion }: EffectFxLayerProps) {
  if (!preview && activeGlitch <= 0) {
    return null;
  }

  const clampedGlitch = Math.max(0, Math.min(1, activeGlitch));
  const clampedProgress = preview ? Math.max(0, Math.min(1, preview.progress)) : 0;
  const glitchClass = reducedMotion ? "editor-fx-glitch-ghost is-static" : "editor-fx-glitch-ghost";

  return (
    <>
      {clampedGlitch > 0 ? (
        <div
          data-testid="stage-fx-glitch"
          className={glitchClass}
          style={{ opacity: clampedGlitch, pointerEvents: "none" }}
          aria-hidden="true"
        />
      ) : null}
      {preview ? (
        <>
          <div data-testid="stage-fx-preview-badge" className="editor-fx-stage-badge">
            <span>{preview.badgeText}</span>
            {preview.badgeMeta ? (
              <span className="editor-fx-stage-badge-meta">{preview.badgeMeta}</span>
            ) : null}
          </div>
          <div
            data-testid="stage-fx-preview-progress"
            className="editor-fx-stage-progress"
            aria-hidden="true"
          >
            <span
              className="editor-fx-stage-progress-fill"
              style={{ transform: `scaleX(${clampedProgress.toFixed(4)})` }}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
