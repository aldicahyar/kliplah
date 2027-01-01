import { useCallback, useMemo, useRef } from "react";
import type { CoverPreview } from "../../../api/cover";
import { cardBumperToCover, cardCoverToBumper, isCardCover } from "../../cover/coverCard";
import type { CardCoverAction } from "../../cover/coverDoc";
import type { EditAction, EditDoc } from "../../doc";
import { CardLook } from "../bumper/CardLook";
import { CardPictures } from "../bumper/CardPictures";
import { CardTexts } from "../bumper/CardTexts";
import { PresetGallery } from "../bumper/PresetGallery";
import { SavedBumpers } from "../bumper/SavedBumpers";
import { SuggestionNotes } from "../bumper/SuggestionNotes";
import { useCardSuggestion } from "../bumper/useCardSuggestion";
import { hasLogo } from "../hasLogo";

export interface CoverCardPanelProps {
  clipId: string;
  doc: EditDoc;
  projectStyle: Record<string, unknown>;
  updatedAt: string;
  sampleRevision: string;
  locked: boolean;
  playerTime: number;
  coverPreview: CoverPreview | null;
  onShowCover: () => void;
  onCropLockChange?: (locked: boolean) => void;
  flushNow: () => Promise<boolean>;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

/** Translates card-bumper edits into card-cover actions; drops timing, sound, and any setBumper action. */
function toCardCoverAction(action: EditAction): CardCoverAction | null {
  if (action.type === "patchBumper" && action.patch.kind === "kartu") {
    // CardPictures, CardTexts, and CardLook never patch preset; duration/transition/sound belong to bumpers only.
    const {
      kind: _kind,
      preset: _preset,
      duration: _duration,
      transition: _transition,
      sound: _sound,
      ...patch
    } = action.patch;
    return { type: "patchCardCover", patch };
  }
  if (action.type === "patchBumperPicture") {
    return { type: "patchCardCoverPicture", index: action.index, patch: action.patch };
  }
  if (action.type === "setBumperPicture") {
    return { type: "setCardCoverPicture", index: action.index, base: action.base };
  }
  return null;
}

/** Intro card presets and saved cards wired onto the clip's card cover. */
export function CoverCardPanel({
  clipId,
  doc,
  projectStyle,
  updatedAt,
  sampleRevision,
  locked,
  playerTime,
  coverPreview,
  onShowCover,
  onCropLockChange,
  flushNow,
  dispatch,
  preview,
  commit,
}: CoverCardPanelProps) {
  const activeCard = isCardCover(doc.cover) ? doc.cover : null;
  const cardBumper = useMemo(() => (activeCard ? cardCoverToBumper(activeCard) : null), [activeCard]);
  const firstFrameRef = useRef(doc.cover?.first_frame ?? false);
  firstFrameRef.current = doc.cover?.first_frame ?? false;
  const activeCardRef = useRef(activeCard);
  activeCardRef.current = activeCard;

  const dispatchCard = useCallback((action: EditAction) => {
    const mapped = toCardCoverAction(action);
    if (mapped) dispatch(mapped);
  }, [dispatch]);

  const previewCard = useCallback((action: EditAction) => {
    const mapped = toCardCoverAction(action);
    if (mapped) preview(mapped);
  }, [preview]);

  const suggestion = useCardSuggestion({
    clipId,
    position: "intro",
    bumper: cardBumper,
    locked,
    inClipOnly: true,
    dispatch: dispatchCard,
    onApply: (card) => dispatch({ type: "setCover", cover: cardBumperToCover(card, firstFrameRef.current) }),
    onDone: onShowCover,
  });

  const settled = async () => {
    commit();
    await flushNow();
    return activeCardRef.current ? cardCoverToBumper(activeCardRef.current) : null;
  };

  return (
    <>
      <SavedBumpers
        clipId={clipId}
        position="intro"
        aspect={doc.aspect}
        sampleRevision={sampleRevision}
        bumper={cardBumper}
        settled={settled}
        cardsOnly
        onUse={(id) => void suggestion.suggest({ kind: "saved", id })}
      >
        <SuggestionNotes of="saved" suggestion={suggestion} />
      </SavedBumpers>
      <button type="button" className="editor-btn" onClick={() => void suggestion.suggest({ kind: "random" })}>
        Acak
      </button>
      <SuggestionNotes of="random" suggestion={suggestion} />
      <PresetGallery
        clipId={clipId}
        position="intro"
        aspect={doc.aspect}
        sampleRevision={sampleRevision}
        chosen={activeCard?.preset ?? null}
        onPick={(preset) => {
          if (preset === activeCard?.preset && !suggestion.pending) onShowCover();
          else void suggestion.suggest({ kind: "preset", preset });
        }}
      />
      <SuggestionNotes of="preset" suggestion={suggestion} />
      {cardBumper ? (
        <fieldset className="cover-panel editor-lib-section" disabled={suggestion.pending}>
          <CardPictures
            position="intro"
            dispatch={suggestion.putPicture}
            preview={previewCard}
            commit={commit}
            card={cardBumper}
            cardCover={activeCard ?? undefined}
            made={suggestion.made}
            clipId={clipId}
            pieces={doc.pieces}
            aspect={doc.aspect}
            updatedAt={updatedAt}
            playerTime={playerTime}
            bumperPreview={coverPreview}
            onShow={onShowCover}
            onCropLockChange={onCropLockChange}
          />
          <CardTexts
            position="intro"
            dispatch={dispatchCard}
            preview={previewCard}
            commit={commit}
            card={cardBumper}
          />
          <CardLook
            position="intro"
            dispatch={dispatchCard}
            preview={previewCard}
            commit={commit}
            card={cardBumper}
            locked={locked}
            hasLogo={hasLogo(doc.style, projectStyle)}
          />
        </fieldset>
      ) : null}
    </>
  );
}
