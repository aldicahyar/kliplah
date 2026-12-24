import { useRef } from "react";
import { isRecord } from "../../lib/overlayEdit";
import { GestureSliderInput } from "./SliderField";

export interface BoxStyleValues {
  enabled: boolean;
  color: string;
  opacity: number;
  padding: number;
  radius: number;
  width: "text" | "full";
  filled: boolean;
  outline_width: number;
}

export type BoxControlKey = keyof BoxStyleValues;

export const DEFAULT_STYLE_BOX: BoxStyleValues = {
  enabled: false,
  color: "#000000",
  opacity: 0.6,
  padding: 16,
  radius: 12,
  width: "text",
  filled: true,
  outline_width: 4,
};

export const DEFAULT_LABEL_BOX: BoxStyleValues = {
  enabled: true,
  color: "#000000",
  opacity: 0.6,
  padding: 16,
  radius: 0,
  width: "text",
  filled: true,
  outline_width: 4,
};

export function readBoxControlValues(
  raw: unknown,
  defaults: BoxStyleValues,
  allowWidth = true,
): BoxStyleValues {
  const rec = isRecord(raw) ? raw : {};
  return {
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : defaults.enabled,
    color: typeof rec.color === "string" ? rec.color : defaults.color,
    opacity: typeof rec.opacity === "number" && Number.isFinite(rec.opacity) ? rec.opacity : defaults.opacity,
    padding: typeof rec.padding === "number" && Number.isFinite(rec.padding) ? rec.padding : defaults.padding,
    radius: typeof rec.radius === "number" && Number.isFinite(rec.radius) ? rec.radius : defaults.radius,
    width: allowWidth && rec.width === "full" ? "full" : "text",
    filled: typeof rec.filled === "boolean" ? rec.filled : defaults.filled,
    outline_width:
      typeof rec.outline_width === "number" && Number.isFinite(rec.outline_width)
        ? rec.outline_width
        : defaults.outline_width,
  };
}

export interface BoxControlsProps {
  box: BoxStyleValues;
  allowWidth: boolean;
  /** Whether the box may be drawn as an outline only. */
  allowFill?: boolean;
  label?: string;
  locked: boolean;
  onPreview: (key: BoxControlKey, value: BoxStyleValues[BoxControlKey]) => void;
  onCommit: (key: BoxControlKey, value: BoxStyleValues[BoxControlKey]) => void;
}

export function BoxControls({
  box,
  allowWidth,
  allowFill = true,
  label = "Kotak latar",
  locked,
  onPreview,
  onCommit,
}: BoxControlsProps) {
  const latestRef = useRef<BoxStyleValues>(box);
  latestRef.current = box;

  const previewKey = <K extends BoxControlKey>(key: K, value: BoxStyleValues[K]) => {
    if (locked) return;
    latestRef.current = { ...latestRef.current, [key]: value };
    onPreview(key, value);
  };

  const commitKey = <K extends BoxControlKey>(key: K, value: BoxStyleValues[K]) => {
    if (locked) return;
    latestRef.current = { ...latestRef.current, [key]: value };
    onCommit(key, value);
  };

  const opacityPct = Math.round(box.opacity * 100);

  return (
    <div className="editor-box-controls">
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={box.enabled}
          disabled={locked}
          onChange={(e) => commitKey("enabled", e.target.checked)}
        />
        <span>{label}</span>
      </label>

      {box.enabled ? (
        <>
          <label className="editor-field">
            <span>Warna</span>
            <input
              type="color"
              value={box.color}
              disabled={locked}
              onChange={(e) => previewKey("color", e.target.value)}
              onBlur={() => commitKey("color", latestRef.current.color)}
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
              onCommit={() => commitKey("opacity", latestRef.current.opacity)}
            />
          </label>

          <label className="editor-field">
            <span>{`Sudut (${box.radius} px)`}</span>
            <GestureSliderInput
              aria-label="Sudut"
              min={0}
              max={80}
              step={1}
              value={box.radius}
              disabled={locked}
              onPreviewValue={(val) => previewKey("radius", Math.round(val))}
              onCommit={() => commitKey("radius", latestRef.current.radius)}
            />
          </label>

          <label className="editor-field">
            <span>{`Padding (${box.padding} px)`}</span>
            <GestureSliderInput
              aria-label="Padding"
              min={0}
              max={60}
              step={1}
              value={box.padding}
              disabled={locked}
              onPreviewValue={(val) => previewKey("padding", Math.round(val))}
              onCommit={() => commitKey("padding", latestRef.current.padding)}
            />
          </label>

          {allowWidth ? (
            <label className="editor-field">
              <span>Lebar</span>
              <select
                value={box.width}
                disabled={locked}
                onChange={(e) =>
                  commitKey("width", e.target.value === "full" ? "full" : "text")
                }
              >
                <option value="text">Selebar teks</option>
                <option value="full">Selebar layar</option>
              </select>
            </label>
          ) : null}

          {allowFill ? (
            <label className="editor-field">
              <span>Isi</span>
              <select
                value={box.filled ? "filled" : "outline"}
                disabled={locked}
                onChange={(e) => commitKey("filled", e.target.value !== "outline")}
              >
                <option value="filled">Penuh</option>
                <option value="outline">Garis saja</option>
              </select>
            </label>
          ) : null}

          {allowFill && !box.filled ? (
            <label className="editor-field">
              <span>{`Tebal garis (${box.outline_width} px)`}</span>
              <GestureSliderInput
                aria-label="Tebal garis"
                min={1}
                max={20}
                step={1}
                value={box.outline_width}
                disabled={locked}
                onPreviewValue={(val) => previewKey("outline_width", Math.round(val))}
                onCommit={() => commitKey("outline_width", latestRef.current.outline_width)}
              />
            </label>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
