import { useRef } from "react";
import { isRecord } from "../../lib/overlayEdit";
import { SOFTNESS_MAX } from "../textGlow";
import { GestureSliderInput } from "./SliderField";

export interface ShadowValues {
  enabled: boolean;
  color: string;
  opacity: number;
  distance: number;
  softness: number;
}

export type ShadowKey = keyof ShadowValues;

const MAX_DISTANCE_PX = 20;
/** Same defaults as `ShadowStyle` in backend/app/domain/style.py. */
const DEFAULT_SHADOW: ShadowValues = {
  enabled: false,
  color: "#000000",
  opacity: 0.6,
  distance: 6,
  softness: 0,
};

export function readShadowValues(raw: unknown): ShadowValues {
  const rec = isRecord(raw) ? raw : {};
  return {
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : DEFAULT_SHADOW.enabled,
    color: typeof rec.color === "string" ? rec.color : DEFAULT_SHADOW.color,
    opacity: typeof rec.opacity === "number" ? rec.opacity : DEFAULT_SHADOW.opacity,
    distance: typeof rec.distance === "number" ? rec.distance : DEFAULT_SHADOW.distance,
    softness: typeof rec.softness === "number" ? rec.softness : DEFAULT_SHADOW.softness,
  };
}

export interface ShadowControlsProps {
  shadow: ShadowValues;
  /** False where the renderer cannot blur the shadow. */
  allowSoftness?: boolean;
  locked: boolean;
  onPreview: (key: ShadowKey, value: ShadowValues[ShadowKey]) => void;
  onCommit: (key: ShadowKey, value: ShadowValues[ShadowKey]) => void;
}

/** Text shadow of the subtitle, the hook or the source label. */
export function ShadowControls({
  shadow,
  allowSoftness = true,
  locked,
  onPreview,
  onCommit,
}: ShadowControlsProps) {
  const latestRef = useRef<ShadowValues>(shadow);
  latestRef.current = shadow;

  const previewKey = <K extends ShadowKey>(key: K, value: ShadowValues[K]) => {
    if (locked) return;
    latestRef.current = { ...latestRef.current, [key]: value };
    onPreview(key, value);
  };
  const commitKey = (key: ShadowKey) => {
    if (!locked) onCommit(key, latestRef.current[key]);
  };
  const opacityPct = Math.round(shadow.opacity * 100);

  return (
    <div className="editor-box-controls" role="group" aria-label="Bayangan">
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={shadow.enabled}
          disabled={locked}
          onChange={(e) => onCommit("enabled", e.target.checked)}
        />
        <span>Bayangan</span>
      </label>
      {shadow.enabled ? (
        <>
          <label className="editor-field">
            <span>Warna</span>
            <input
              type="color"
              value={shadow.color}
              disabled={locked}
              onChange={(e) => previewKey("color", e.target.value)}
              onBlur={() => commitKey("color")}
            />
          </label>
          <label className="editor-field">
            <span>{`Opasitas (${opacityPct}%)`}</span>
            <GestureSliderInput
              aria-label="Opasitas"
              min={0}
              max={100}
              step={5}
              value={opacityPct}
              disabled={locked}
              onPreviewValue={(val) => previewKey("opacity", Math.round(val) / 100)}
              onCommit={() => commitKey("opacity")}
            />
          </label>
          <label className="editor-field">
            <span>{`Jarak (${shadow.distance} px)`}</span>
            <GestureSliderInput
              aria-label="Jarak"
              min={0}
              max={MAX_DISTANCE_PX}
              step={1}
              value={shadow.distance}
              disabled={locked}
              onPreviewValue={(val) => previewKey("distance", Math.round(val))}
              onCommit={() => commitKey("distance")}
            />
          </label>
          {allowSoftness ? (
            <label className="editor-field">
              <span>{`Kelembutan (${shadow.softness} px)`}</span>
              <GestureSliderInput
                aria-label="Kelembutan"
                min={0}
                max={SOFTNESS_MAX}
                step={1}
                value={shadow.softness}
                disabled={locked}
                onPreviewValue={(val) => previewKey("softness", Math.round(val))}
                onCommit={() => commitKey("softness")}
              />
            </label>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
