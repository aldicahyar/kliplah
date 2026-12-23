import { memo, useCallback, useEffect, useState } from "react";
import { useFonts, useStylePresets, type StylePreset } from "../../api/system";
import { ensureFontLoaded } from "../../lib/fontLoader";
import type { EditAction } from "../doc";
import { isPresetActive } from "../stylePresets";
import { StylePresetTile } from "./StylePresetTile";

export interface StylePresetGalleryProps {
  docStyle: Record<string, unknown>;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

/** The stage only loads the font of the open clip; every tile needs its own. */
function usePresetFonts(presets: StylePreset[] | undefined) {
  const { data: fonts } = useFonts();
  useEffect(() => {
    if (!presets || !fonts) return;
    const families = new Set(presets.map((preset) => preset.style.font_family));
    for (const font of fonts) {
      if (families.has(font.family)) void ensureFontLoaded(font.family, font.file_url);
    }
  }, [presets, fonts]);
}

export const StylePresetGallery = memo(function StylePresetGallery({
  docStyle,
  locked,
  dispatch,
}: StylePresetGalleryProps) {
  const { data: presets, isPending, isError } = useStylePresets();
  const [appliedId, setAppliedId] = useState<string | null>(null);
  usePresetFonts(presets);

  const handleApply = useCallback(
    (preset: StylePreset) => {
      dispatch({ type: "applyStylePreset", presetStyle: preset.style });
      setAppliedId(preset.id);
    },
    [dispatch],
  );

  // Undo or a manual change takes the preset out of use, and the message with it.
  const applied = presets?.find(
    (preset) => preset.id === appliedId && isPresetActive(docStyle, preset.style),
  );

  return (
    <>
      <h2 className="editor-lib-heading caps">Preset gaya</h2>
      {isPending ? <p className="key-footnote">Memuat preset...</p> : null}
      {isError ? (
        <p className="editor-field-error" role="alert">
          Preset gaya gagal dimuat.
        </p>
      ) : null}
      {presets ? (
        <div className="style-preset-grid" role="group" aria-label="Preset gaya">
          {presets.map((preset) => (
            <StylePresetTile
              key={preset.id}
              preset={preset}
              active={isPresetActive(docStyle, preset.style)}
              locked={locked}
              onApply={handleApply}
            />
          ))}
        </div>
      ) : null}
      {applied ? (
        <p className="key-footnote" role="status">{`Preset "${applied.name}" diterapkan.`}</p>
      ) : null}
    </>
  );
});
