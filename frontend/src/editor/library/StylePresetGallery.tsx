import { memo, useCallback, useMemo } from "react";
import { useNotice } from "../../components/notice/NoticeProvider";
import { useUserStylePresets } from "../../api/stylePresets";
import { useStylePresets, type StylePreset } from "../../api/system";
import { isRecord } from "../../lib/overlayEdit";
import { usePreviewFonts } from "../../lib/usePreviewFonts";
import type { StyleAction } from "../keyword/keywordDoc";
import { isPresetActive } from "../stylePresets";
import { StylePresetTile } from "./StylePresetTile";
import { UserPresetSection } from "./UserPresetSection";

export interface StylePresetGalleryProps {
  docStyle: Record<string, unknown>;
  locked: boolean;
  /** `onApplied` runs once the style is on the clip, which can wait for the keywords. */
  onApplyStyle: (action: StyleAction, onApplied?: () => void) => void;
}

function collectFontFamilies(styles: ReadonlyArray<Record<string, unknown>>): Array<string | null> {
  const families: Array<string | null> = [];
  for (const style of styles) {
    const main = style.font_family;
    if (typeof main === "string") families.push(main);
    const sub = isRecord(style.subtitle) ? style.subtitle : {};
    if (typeof sub.highlight_font === "string") families.push(sub.highlight_font);
  }
  return families;
}

export const StylePresetGallery = memo(function StylePresetGallery({
  docStyle,
  locked,
  onApplyStyle,
}: StylePresetGalleryProps) {
  const { data: presets, isPending, isError } = useStylePresets();
  const {
    data: userPresets,
    isPending: userPending,
    isError: userError,
  } = useUserStylePresets();
  const { pushNotice } = useNotice();

  const presetFamilies = useMemo(() => {
    const styles: Array<Record<string, unknown>> = [];
    if (presets) {
      for (const preset of presets) styles.push(preset.style);
    }
    if (userPresets) {
      for (const preset of userPresets) {
        if (preset.style) styles.push(preset.style);
      }
    }
    return collectFontFamilies(styles);
  }, [presets, userPresets]);
  usePreviewFonts(presetFamilies);

  const handleApply = useCallback(
    (preset: StylePreset) => {
      onApplyStyle({ type: "applyStylePreset", presetStyle: preset.style }, () =>
        pushNotice({ message: `Preset "${preset.name}" diterapkan.` }),
      );
    },
    [onApplyStyle, pushNotice],
  );

  const showGroupHeadings =
    userPending || userError || Boolean(userPresets && userPresets.length > 0);

  return (
    <>
      <h2 className="editor-lib-heading caps">Preset gaya</h2>
      <UserPresetSection
        docStyle={docStyle}
        locked={locked}
        onApply={handleApply}
      />
      {showGroupHeadings ? <h3 className="style-preset-subheading caps">Bawaan</h3> : null}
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
    </>
  );
});
