import type { ReactNode } from "react";
import type { SoundCatalog } from "../../audio/soundCatalog";
import type { SoundAudition } from "../../audio/useSoundAudition";
import type { BumperSpec } from "../../bumper/bumperDoc";
import type { EditDoc } from "../../doc";
import { hasLogo } from "../hasLogo";
import type { BumperLink } from "./bumperLink";
import type { BumperEdit } from "./bumperEdit";
import { CardLook } from "./CardLook";
import { CardPictures } from "./CardPictures";
import { CardSound } from "./CardSound";
import { CardTexts } from "./CardTexts";
import { PresetGallery } from "./PresetGallery";
import { SuggestionNotes } from "./SuggestionNotes";
import type { CardSuggestion } from "./useCardSuggestion";

export interface CardPanelProps extends BumperEdit {
  clipId: string;
  doc: EditDoc;
  projectStyle: Record<string, unknown>;
  bumper: BumperSpec | null;
  locked: boolean;
  playerTime: number;
  sounds: SoundCatalog;
  audition: SoundAudition;
  link: BumperLink;
  suggestion: CardSuggestion;
  /** What else can be set for a card. */
  children: ReactNode;
}

/** The designs, and what is on the card once one was picked. */
export function CardPanel({
  clipId, doc, projectStyle, bumper, locked, playerTime, sounds, audition, link, suggestion, children, ...edit
}: CardPanelProps) {
  const card = bumper?.kind === "kartu" ? bumper : null;
  const { pending, suggest } = suggestion;
  return (
    <>
      <button type="button" className="editor-btn" onClick={() => void suggest({ kind: "random" })}>
        Acak
      </button>
      <SuggestionNotes of="random" suggestion={suggestion} />
      <PresetGallery
        clipId={clipId}
        position={edit.position}
        aspect={doc.aspect}
        sampleRevision={link.sampleRevision}
        chosen={card?.preset ?? null}
        onPick={(preset) => {
          if (preset === card?.preset && !pending) link.onShowBumper();
          else void suggest({ kind: "preset", preset });
        }}
      />
      <SuggestionNotes of="preset" suggestion={suggestion} />
      {card ? (
        // What is changed here while a new card is on its way would be lost.
        <fieldset className="cover-panel editor-lib-section" disabled={pending}>
          <CardPictures
            {...edit}
            dispatch={suggestion.putPicture}
            card={card}
            made={suggestion.made}
            clipId={clipId}
            pieces={doc.pieces}
            aspect={doc.aspect}
            updatedAt={link.updatedAt}
            playerTime={playerTime}
            bumperPreview={link.bumperPreview}
            onShow={link.onShowBumper}
          />
          <CardTexts {...edit} card={card} />
          <CardLook {...edit} card={card} locked={locked} hasLogo={hasLogo(doc.style, projectStyle)} />
          <CardSound {...edit} card={card} locked={locked} sounds={sounds} audition={audition} />
          {children}
        </fieldset>
      ) : null}
    </>
  );
}
