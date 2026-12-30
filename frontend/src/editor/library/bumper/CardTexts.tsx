import { useId } from "react";
import { BUMPER_TABLE, type CardBumper, type PresetId } from "../../bumper/bumperDoc";
import { coverWords } from "../../cover/coverDoc";
import { AccentWords } from "../cover/AccentWords";
import type { BumperEdit } from "./bumperEdit";

/** Designs that put the text in someone's mouth. */
const QUOTES: ReadonlySet<PresetId> = new Set(["kutipan", "kotak_pesan"]);

export interface CardTextsProps extends BumperEdit {
  card: CardBumper;
}

interface TextFieldProps extends CardTextsProps {
  part: "text" | "small_text";
  label: string;
}

function TextField({ part, label, card, position, preview, commit }: TextFieldProps) {
  const roomId = useId();
  const longest = BUMPER_TABLE.limits[part];
  const value = card[part];
  return (
    <div className="editor-field">
      <label className="editor-field">
        <span>{label}</span>
        <input
          type="text"
          value={value}
          maxLength={longest}
          aria-describedby={roomId}
          onChange={(e) => preview({ type: "patchBumper", position, patch: { kind: "kartu", [part]: e.target.value } })}
          onBlur={commit}
        />
      </label>
      <span id={roomId} className="key-footnote">{`Sisa ${Math.max(0, longest - [...value].length)} huruf`}</span>
    </div>
  );
}

export function CardTexts(props: CardTextsProps) {
  const { card, position, dispatch } = props;
  const words = coverWords(card.text);
  const accent = card.accent_word ?? null;
  return (
    <>
      <h3 className="editor-lib-subheading caps">Teks</h3>
      <TextField {...props} part="text" label="Teks utama" />
      {QUOTES.has(card.preset) ? <p className="key-footnote">Pastikan ucapan ini milik orang di gambar.</p> : null}
      {words.length > 0 ? (
        <div className="editor-field">
          <span aria-hidden="true">Kata aksen</span>
          <AccentWords
            words={words}
            accent={accent !== null && accent < words.length ? accent : null}
            onPick={(accent_word) => dispatch({ type: "patchBumper", position, patch: { kind: "kartu", accent_word } })}
          />
        </div>
      ) : null}
      <TextField {...props} part="small_text" label="Teks kecil" />
    </>
  );
}
