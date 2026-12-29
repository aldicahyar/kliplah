import { useMemo } from "react";
import { useFonts } from "../../api/system";
import type { EditAction, EditDoc } from "../doc";
import {
  FontPickerButton,
  selectableFontFamilies,
  type FontPickerOption,
} from "../picker/FontPicker";
import { InOutAnimationPickers } from "../picker/InOutAnimationPickers";
import { SourceLabelSample } from "../picker/TextOverlaySample";
import { SOURCE_LABEL_SIZE_LIMITS, readSourceLabel } from "../sourceLabel";
import { BoxControls } from "./BoxControls";
import { ShadowControls, readShadowValues } from "./ShadowControls";
import { GestureSliderInput } from "./SliderField";

export interface SourceLabelPropsView {
  doc: EditDoc;
  projectStyle?: Record<string, unknown>;
  labelText?: string;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
}

const [MIN_SIZE, MAX_SIZE] = SOURCE_LABEL_SIZE_LIMITS;
/** Controls that change in one click; the others preview while they move and are saved at the end. */
const INSTANT_KEYS = new Set(["enabled", "width", "filled"]);

export function SourceLabelProps({
  doc,
  projectStyle,
  labelText = "",
  locked,
  dispatch,
  preview,
  commit,
}: SourceLabelPropsView) {
  const { data: fonts, isPending: fontsPending, isError: fontsError } = useFonts();
  const style = useMemo(() => readSourceLabel(doc.style, projectStyle), [doc.style, projectStyle]);
  const { outlineWidth, ...box } = style.box;
  const families = useMemo(() => selectableFontFamilies(fonts), [fonts]);
  const fontOptions = useMemo<FontPickerOption[]>(
    () => families.map((family) => ({ value: family, label: family, previewFamily: family })),
    [families],
  );
  const fontEmptyMessage = fontsPending
    ? "Memuat daftar huruf..."
    : fontsError
      ? "Daftar huruf gagal dimuat."
      : "Tidak ada huruf tersedia.";
  const fontEmptyRole = fontsError ? "alert" : "status";
  const opacityPct = Math.round(style.opacity * 100);

  const previewLabel = (patch: Record<string, unknown>) => {
    if (!locked) preview({ type: "setSourceLabel", patch });
  };
  const commitPart = (part: "box" | "shadow", key: string, value: unknown) => {
    if (INSTANT_KEYS.has(key)) dispatch({ type: "setSourceLabel", patch: { [part]: { [key]: value } } });
    else commit();
  };

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Label sumber</h2>
      <FontPickerButton
        label="Jenis huruf"
        title="Pilih jenis huruf label sumber"
        description="Huruf khusus untuk label sumber klip."
        options={fontOptions}
        value={style.fontFamily}
        disabled={locked}
        emptyMessage={fontEmptyMessage}
        emptyRole={fontEmptyRole}
        onPick={(value) => dispatch({ type: "setSourceLabel", patch: { font_family: value } })}
      />
      <label className="editor-field">
        <span>{`Ukuran (${style.size} px)`}</span>
        <GestureSliderInput
          aria-label="Ukuran (px)"
          min={MIN_SIZE}
          max={MAX_SIZE}
          step={1}
          value={style.size}
          disabled={locked}
          onPreviewValue={(value) => previewLabel({ size: Math.round(value) })}
          onCommit={commit}
        />
      </label>
      <label className="editor-field">
        <span>Warna teks</span>
        <input
          type="color"
          value={style.color}
          disabled={locked}
          onChange={(e) => previewLabel({ color: e.target.value })}
          onBlur={commit}
        />
      </label>
      <label className="editor-field">
        <span>{`Kepekatan teks (${opacityPct}%)`}</span>
        <GestureSliderInput
          aria-label="Kepekatan teks"
          min={0}
          max={100}
          step={5}
          value={opacityPct}
          disabled={locked}
          onPreviewValue={(value) => previewLabel({ opacity: Math.round(value) / 100 })}
          onCommit={commit}
        />
      </label>
      <BoxControls
        box={{ ...box, outline_width: outlineWidth }}
        allowWidth={false}
        locked={locked}
        onPreview={(key, value) => previewLabel({ box: { [key]: value } })}
        onCommit={(key, value) => commitPart("box", key, value)}
      />
      <ShadowControls
        shadow={readShadowValues(style.shadow ? { ...style.shadow, enabled: true } : null)}
        allowSoftness={false}
        locked={locked}
        onPreview={(key, value) => previewLabel({ shadow: { [key]: value } })}
        onCommit={(key, value) => commitPart("shadow", key, value)}
      />
      <InOutAnimationPickers
        subject="source"
        inValue={style.animation.in}
        outValue={style.animation.out}
        locked={locked}
        renderSample={(direction, type, timeS) => (
          <SourceLabelSample
            style={style}
            text={labelText}
            direction={direction}
            type={type}
            timeS={timeS}
          />
        )}
        onChange={(animation) => dispatch({ type: "setSourceLabel", patch: { animation } })}
      />
      {style.x !== null || style.y !== null ? (
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => dispatch({ type: "setSourceLabel", patch: { x: null, y: null } })}
        >
          Kembalikan ke posisi otomatis
        </button>
      ) : null}
    </div>
  );
}
