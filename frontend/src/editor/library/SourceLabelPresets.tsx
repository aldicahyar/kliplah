import { memo, useMemo } from "react";
import { useSourceLabelPresets, type SourceLabelPreset } from "../../api/projectSource";
import { CanvasProvider } from "../CanvasContext";
import { DEFAULT_CANVAS, type OutputCanvas } from "../canvas";
import type { EditAction } from "../doc";
import {
  isLookActive,
  readSourceLabel,
  sourceLabelDisplayText,
  sourceLabelLayout,
  type SourceLabelStyle,
} from "../sourceLabel";
import { StageSourceLabel } from "../stage/StageSourceLabel";

const SAMPLE_TEXT = "Nama sumber";
const SAMPLE_DURATION_S = 1;
/** Same proportions as `.source-preset-sample`. */
const SAMPLE_CANVAS: OutputCanvas = {
  ...DEFAULT_CANVAS,
  width: 300,
  height: 100,
  safeAreaPct: { top: 0, bottom: 0, left: 0, right: 0 },
};

/** The preset's look, centered in the tile. */
function sampleStyle(preset: SourceLabelPreset, text: string): SourceLabelStyle {
  const style = readSourceLabel({ source_label: preset.look });
  const { rect } = sourceLabelLayout(sourceLabelDisplayText(text), style, SAMPLE_CANVAS);
  return {
    ...style,
    x: (SAMPLE_CANVAS.width - rect.w) / 2 / SAMPLE_CANVAS.width,
    y: (SAMPLE_CANVAS.height - rect.h) / 2 / SAMPLE_CANVAS.height,
  };
}

interface PresetTileProps {
  preset: SourceLabelPreset;
  text: string;
  active: boolean;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

const PresetTile = memo(function PresetTile({ preset, text, active, locked, dispatch }: PresetTileProps) {
  const style = useMemo(() => sampleStyle(preset, text), [preset, text]);
  return (
    <button
      type="button"
      className="style-preset-tile"
      aria-label={`Terapkan preset label ${preset.name}`}
      aria-pressed={active}
      title={preset.description}
      disabled={locked}
      onClick={() => dispatch({ type: "setSourceLabel", patch: preset.look })}
    >
      <span className="source-preset-sample" aria-hidden="true">
        <StageSourceLabel text={text} style={style} outTime={0} durationS={SAMPLE_DURATION_S} />
      </span>
      <span className="style-preset-name">{preset.name}</span>
    </button>
  );
});

export interface SourceLabelPresetsProps {
  labelText: string;
  style: SourceLabelStyle;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

export function SourceLabelPresets({ labelText, style, locked, dispatch }: SourceLabelPresetsProps) {
  const { data: presets, isPending, isError } = useSourceLabelPresets();
  return (
    <>
      <h2 className="editor-lib-heading caps">Preset label</h2>
      {isPending ? <p className="key-footnote">Memuat preset...</p> : null}
      {isError ? (
        <p className="editor-field-error" role="alert">
          Preset label gagal dimuat.
        </p>
      ) : null}
      {presets ? (
        <CanvasProvider value={SAMPLE_CANVAS}>
          <div className="style-preset-grid" role="group" aria-label="Preset label">
            {presets.map((preset) => (
              <PresetTile
                key={preset.id}
                preset={preset}
                text={labelText || SAMPLE_TEXT}
                active={isLookActive(style, preset.look)}
                locked={locked}
                dispatch={dispatch}
              />
            ))}
          </div>
        </CanvasProvider>
      ) : null}
    </>
  );
}
