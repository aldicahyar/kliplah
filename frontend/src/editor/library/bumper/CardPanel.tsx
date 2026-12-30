import { useRef, useState, type ReactNode } from "react";
import type { SoundCatalog } from "../../audio/soundCatalog";
import type { SoundAudition } from "../../audio/useSoundAudition";
import type { BumperSpec } from "../../bumper/bumperDoc";
import type { EditAction, EditDoc } from "../../doc";
import { CoverError, CoverStatus } from "../cover/CoverNotes";
import { hasLogo } from "../hasLogo";
import type { BumperLink } from "./bumperLink";
import type { BumperEdit } from "./bumperEdit";
import { CardLook } from "./CardLook";
import { CardPictures } from "./CardPictures";
import { CardSound } from "./CardSound";
import { CardTexts } from "./CardTexts";
import { PresetGallery } from "./PresetGallery";
import { useCardSuggestion } from "./useCardSuggestion";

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
  /** What else can be set for a card. */
  children: ReactNode;
}

/** The designs, and what is on the card once one was picked. */
export function CardPanel({
  clipId, doc, projectStyle, bumper, locked, playerTime, sounds, audition, link, children, ...edit
}: CardPanelProps) {
  const { position, dispatch } = edit;
  const card = bumper?.kind === "kartu" ? bumper : null;
  /** How many cards were put in; a picture that was asked for before the last one is not for it. */
  const [made, setMade] = useState(0);
  /** A picture that came while a card is being made; it is only used when that fails. */
  const waitingRef = useRef<EditAction | null>(null);
  const { pending, error, suggest, isPending } = useCardSuggestion({
    clipId, position, bumper, locked, dispatch,
    onDone: () => {
      waitingRef.current = null;
      setMade((n) => n + 1);
      link.onShowBumper();
    },
    onKept: () => {
      if (waitingRef.current) dispatch(waitingRef.current);
      waitingRef.current = null;
    },
  });
  return (
    <>
      <PresetGallery
        clipId={clipId}
        position={position}
        aspect={doc.aspect}
        sampleRevision={link.sampleRevision}
        chosen={card?.preset ?? null}
        onPick={(preset) => {
          if (preset === card?.preset && pending === null) link.onShowBumper();
          else void suggest(preset);
        }}
      />
      <CoverStatus text={pending !== null ? "Menyiapkan kartu..." : null} />
      <CoverError text={error} />
      {card ? (
        // What is changed here while a new card is on its way would be lost.
        <fieldset className="cover-panel editor-lib-section" disabled={pending !== null}>
          <CardPictures
            {...edit}
            dispatch={(action) => {
              if (isPending()) waitingRef.current = action;
              else dispatch(action);
            }}
            card={card}
            made={made}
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
