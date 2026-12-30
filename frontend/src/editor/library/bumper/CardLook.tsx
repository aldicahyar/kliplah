import { CARD_FONTS, presetOf, type CardBumper } from "../../bumper/bumperDoc";
import { FontPickerButton, type FontPickerOption } from "../../picker/FontPicker";
import { HintedSwitch } from "../cover/HintedSwitch";
import type { BumperEdit } from "./bumperEdit";

const FONT_OPTIONS: FontPickerOption[] = CARD_FONTS.map((font) => ({ value: font, label: font, previewFamily: font }));
const COLORS = [
  { part: "color", label: "Warna utama" },
  { part: "accent_color", label: "Warna aksen" },
] as const;

export interface CardLookProps extends BumperEdit {
  card: CardBumper;
  locked: boolean;
  hasLogo: boolean;
}

export function CardLook({ card, locked, hasLogo, position, dispatch, preview, commit }: CardLookProps) {
  const preset = presetOf(card);
  const set = (patch: Partial<Omit<CardBumper, "kind">>) =>
    dispatch({ type: "patchBumper", position, patch: { kind: "kartu", ...patch } });
  const isOwnLook = Boolean(card.color ?? card.accent_color ?? card.font_family);
  return (
    <>
      <h3 className="editor-lib-subheading caps">Gaya</h3>
      <div className="bumper-colors">
        {COLORS.map(({ part, label }) => (
          <label key={part} className="editor-field">
            <span>{label}</span>
            <input
              type="color"
              value={(card[part] ?? preset[part]).toLowerCase()}
              onChange={(e) =>
                preview({ type: "patchBumper", position, patch: { kind: "kartu", [part]: e.target.value } })
              }
              onBlur={commit}
            />
          </label>
        ))}
      </div>
      <FontPickerButton
        label="Jenis huruf"
        title="Pilih jenis huruf kartu"
        description="Dipakai untuk teks utama kartu ini."
        options={FONT_OPTIONS}
        value={card.font_family ?? preset.font_family}
        disabled={locked}
        onPick={(value) => {
          const font = CARD_FONTS.find((item) => item === value);
          if (font) set({ font_family: font });
        }}
      />
      <button
        type="button"
        className="editor-btn"
        disabled={!isOwnLook}
        onClick={() => set({ color: null, accent_color: null, font_family: null })}
      >
        Kembalikan bawaan preset
      </button>
      <HintedSwitch
        label="Logo"
        checked={card.show_logo}
        disabled={!hasLogo}
        hint={hasLogo ? undefined : "Pilih logo dulu di menu Logo."}
        onChange={(show_logo) => set({ show_logo })}
      />
    </>
  );
}
