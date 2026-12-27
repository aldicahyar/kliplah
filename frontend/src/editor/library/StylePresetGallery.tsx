import { memo, useCallback, useMemo, useState } from "react";
import { useStylePresets, type StylePreset } from "../../api/system";
import { isRecord } from "../../lib/overlayEdit";
import { usePreviewFonts } from "../../lib/usePreviewFonts";
import type { EditAction } from "../doc";
import { isPresetActive } from "../stylePresets";
import { StylePresetTile } from "./StylePresetTile";

export interface StylePresetGalleryProps {
  docStyle: Record<string, unknown>;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

export const StylePresetGallery = memo(function StylePresetGallery({
  docStyle,
  locked,
  dispatch,
}: StylePresetGalleryProps) {
  const { data: presets, isPending, isError } = useStylePresets();
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const presetFamilies = useMemo(() => {
    if (!presets) return [];
    const families: Array<string | null> = [];
    for (const preset of presets) {
      const main = preset.style.font_family;
      if (typeof main === "string") families.push(main);
      const sub = isRecord(preset.style.subtitle) ? preset.style.subtitle : {};
      if (typeof sub.highlight_font === "string") families.push(sub.highlight_font);
    }
    return families;
  }, [presets]);
  usePreviewFonts(presetFamilies);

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
