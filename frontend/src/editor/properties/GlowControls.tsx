import { useRef } from "react";
import { isRecord } from "../../lib/overlayEdit";
import { GLOW_SIZE_MAX, GLOW_SIZE_MIN } from "../textGlow";
import { GestureSliderInput } from "./SliderField";

export interface GlowValues {
  enabled: boolean;
  color: string;
  strength: number;
  size: number;
}

export type GlowKey = keyof GlowValues;

const STRENGTH_STEP_PCT = 5;
/** Same defaults as `GlowStyle` in backend/app/domain/style.py. */
const DEFAULT_GLOW: GlowValues = { enabled: false, color: "#00B7FF", strength: 1, size: 12 };

export function readGlowValues(raw: unknown): GlowValues {
  const rec = isRecord(raw) ? raw : {};
  return {
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : DEFAULT_GLOW.enabled,
    color: typeof rec.color === "string" ? rec.color : DEFAULT_GLOW.color,
    strength: typeof rec.strength === "number" ? rec.strength : DEFAULT_GLOW.strength,
    size: typeof rec.size === "number" ? rec.size : DEFAULT_GLOW.size,
  };
}

export interface GlowControlsProps {
  glow: GlowValues;
  locked: boolean;
  onPreview: (key: GlowKey, value: GlowValues[GlowKey]) => void;
  onCommit: (key: GlowKey, value: GlowValues[GlowKey]) => void;
}

/** Single-layer blurred glow behind the subtitle or the hook. */
export function GlowControls({ glow, locked, onPreview, onCommit }: GlowControlsProps) {
  const latestRef = useRef<GlowValues>(glow);
  latestRef.current = glow;

  const previewKey = <K extends GlowKey>(key: K, value: GlowValues[K]) => {
    if (locked) return;
    latestRef.current = { ...latestRef.current, [key]: value };
    onPreview(key, value);
  };
  const commitKey = (key: GlowKey) => {
    if (!locked) onCommit(key, latestRef.current[key]);
  };
  const strengthPct = Math.round(glow.strength * 100);

  return (
    <div className="editor-box-controls" role="group" aria-label="Glow">
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={glow.enabled}
          disabled={locked}
          onChange={(e) => onCommit("enabled", e.target.checked)}
        />
        <span>Glow</span>
      </label>
      {glow.enabled ? (
        <>
          <label className="editor-field">
            <span>Warna</span>
            <input
              type="color"
              value={glow.color}
              disabled={locked}
              onChange={(e) => previewKey("color", e.target.value)}
              onBlur={() => commitKey("color")}
            />
          </label>
          <label className="editor-field">
            <span>{`Kekuatan (${strengthPct}%)`}</span>
            <GestureSliderInput
              aria-label="Kekuatan"
              min={0}
              max={100}
              step={STRENGTH_STEP_PCT}
              value={strengthPct}
              disabled={locked}
              onPreviewValue={(val) => previewKey("strength", Math.round(val) / 100)}
              onCommit={() => commitKey("strength")}
            />
          </label>
          <label className="editor-field">
            <span>{`Ukuran (${glow.size} px)`}</span>
            <GestureSliderInput
              aria-label="Ukuran"
              min={GLOW_SIZE_MIN}
              max={GLOW_SIZE_MAX}
              step={1}
              value={glow.size}
              disabled={locked}
              onPreviewValue={(val) => previewKey("size", Math.round(val))}
              onCommit={() => commitKey("size")}
            />
          </label>
        </>
      ) : null}
    </div>
  );
}
