import { useEffect, useRef, useState } from "react";
import { fetchBumperPreview, type BumperPreview } from "../../../api/bumper";
import type { ClipPiece } from "../../../api/clips";
import { fetchCoverPreview, type CropRect } from "../../../api/cover";
import { presetOf, type CardBumper } from "../../bumper/bumperDoc";
import { canvasFor } from "../../canvas";
import type { CardCoverSpec, CoverBase } from "../../cover/coverDoc";
import { slotAspectForPreset } from "../../cover/freeCrop";
import { CoverFrames } from "../cover/CoverFrames";
import { CoverFraming } from "../cover/CoverFraming";
import { CoverError } from "../cover/CoverNotes";
import { CropFullCardPreview, useCropServerPreview } from "../cover/CropFullCardPreview";
import { FreeCropEditorModal } from "../cover/FreeCropEditorModal";
import { ImageUploads } from "../cover/ImageUploads";
import { useFreeCropDraft } from "../cover/useFreeCropDraft";
import { useFreshMaterials } from "../cover/useFreshMaterials";
import { useOpenRef } from "../useOpenRef";
import type { BumperEdit } from "./bumperEdit";

export interface CardPicturesProps extends BumperEdit {
  card: CardBumper;
  /** Supplied in card-cover mode so `needs_person` preview sync hits the cover endpoint. */
  cardCover?: CardCoverSpec;
  /** Goes up with every new card. */
  made: number;
  clipId: string;
  pieces: ClipPiece[];
  aspect: string;
  updatedAt: string;
  playerTime: number;
  bumperPreview: Pick<BumperPreview, "text_covers_face" | "pictures"> | null;
  onShow: () => void;
  onCropLockChange?: (locked: boolean) => void;
}

interface PictureProps extends CardPicturesProps {
  index: number;
  base: CoverBase;
}

function replacePictureWithCrop(base: CoverBase, crop: CropRect): CoverBase {
  if (base.kind === "frame") {
    return { ...base, crop, x: null, focus_y: null, zoom: 1 };
  }
  return { kind: "asset", asset_id: base.asset_id, crop, x: null, focus_y: null, zoom: 1 };
}

/** Everything about one picture of the card: where it comes from and how it lies. */
function Picture({
  index,
  base,
  card,
  cardCover,
  clipId,
  pieces,
  aspect,
  updatedAt,
  playerTime,
  bumperPreview,
  position,
  dispatch,
  preview,
  commit,
  onShow,
  onCropLockChange,
}: PictureProps) {
  const { data, isError, error } = useFreshMaterials(clipId, updatedAt);
  const [ownOpen, setOwnOpen] = useState(false);
  const openRef = useOpenRef();
  const cardRef = useRef(card);
  const cardCoverRef = useRef(cardCover);
  cardRef.current = card;
  cardCoverRef.current = cardCover;

  const preset = presetOf(card);
  const serverPreview = useCropServerPreview();

  const pickBase = (picked: CoverBase) => {
    if (openRef.current) dispatch({ type: "setBumperPicture", position, index, base: picked });
  };
  const showCard = () => {
    if (openRef.current) onShow();
  };

  const syncServerPreview = (draftBase: CoverBase, crop: CropRect) => {
    if (!preset.needs_person) return;
    const nextPic = replacePictureWithCrop(draftBase, crop);
    const activeCover = cardCoverRef.current;
    if (activeCover) {
      const nextCover: CardCoverSpec = {
        ...activeCover,
        pictures: activeCover.pictures.map((item, i) => (i === index ? nextPic : item)),
      };
      serverPreview.request((signal) => fetchCoverPreview(clipId, nextCover, signal).then((res) => res.url));
      return;
    }
    const nextBumper: CardBumper = {
      ...cardRef.current,
      pictures: cardRef.current.pictures.map((item, i) => (i === index ? nextPic : item)),
    };
    serverPreview.request((signal) => fetchBumperPreview(clipId, position, nextBumper, signal).then((res) => res.url));
  };

  const cropDraft = useFreeCropDraft({
    clipId,
    current: base,
    pieces,
    playerTime,
    onPick: pickBase,
    onShow: showCard,
    onDraftReady: (draftBase, crop) => syncServerPreview(draftBase, crop),
    onDraftReset: serverPreview.reset,
  });

  const onCropLockChangeRef = useRef(onCropLockChange);
  onCropLockChangeRef.current = onCropLockChange;
  useEffect(() => {
    onCropLockChangeRef.current?.(cropDraft.isLocked);
  }, [cropDraft.isLocked]);
  useEffect(() => () => {
    onCropLockChangeRef.current?.(false);
  }, []);

  const activeDraft = cropDraft.draft;
  const label = `Gambar ${index + 1}`;
  const slotAspect = slotAspectForPreset(card.preset, canvasFor(aspect));

  return (
    <>
      <CoverError text={error?.message ?? null} />
      <CoverFrames
        clipId={clipId}
        unreachable={isError}
        current={base}
        pieces={pieces}
        aspect={aspect}
        frames={data?.frames}
        disablePlayerFrame={cropDraft.isLocked}
        playerFramePending={cropDraft.playerPending}
        playerFrameError={cropDraft.playerError}
        onUsePlayerFrame={cropDraft.openFromPlayer}
        onPick={pickBase}
        onShow={showCard}
      />
      <button
        type="button"
        className="editor-btn"
        aria-expanded={ownOpen}
        disabled={cropDraft.isLocked}
        onClick={() => setOwnOpen((was) => !was)}
      >
        Pakai gambar sendiri
      </button>
      {ownOpen ? (
        <div className="cover-own">
          <ImageUploads current={base} onPickAsset={cropDraft.openFromAsset} />
        </div>
      ) : null}
      <CoverFraming
        base={base}
        place={bumperPreview?.pictures[index] ?? null}
        editCropDisabled={cropDraft.isLocked}
        editCropPending={cropDraft.sourcePending}
        editCropError={cropDraft.sourceError}
        onEditCrop={() => cropDraft.openFromExisting(base)}
        onResetCrop={() => dispatch({ type: "patchBumperPicture", position, index, patch: { crop: null } })}
        onMove={(patch) => preview({ type: "patchBumperPicture", position, index, patch })}
        onCommit={commit}
      />
      {activeDraft ? (
        <FreeCropEditorModal
          key={activeDraft.rev}
          open
          title={`Atur Crop ${label}`}
          resultLabel={`Hasil ${label}`}
          sourceUrl={activeDraft.sourceUrl}
          sourceSize={activeDraft.sourceSize}
          slotAspect={slotAspect}
          initialCrop={activeDraft.initialCrop}
          saving={activeDraft.saving}
          sourceFailed={activeDraft.sourceFailed}
          error={activeDraft.error}
          refetchPending={activeDraft.refetchPending}
          onRefetch={activeDraft.origin === "new-player" ? cropDraft.refetchPlayer : undefined}
          onCropChange={cropDraft.updateLiveCrop}
          onCommitPreview={cropDraft.commitLiveCrop}
          onSourceLoad={cropDraft.updateSourceSize}
          onSourceError={cropDraft.handleSourceError}
          onSave={cropDraft.save}
          onCancel={cropDraft.cancel}
          fullCardPreview={
            <CropFullCardPreview
              aspect={aspect}
              sourceUrl={activeDraft.sourceUrl}
              sourceSize={activeDraft.sourceSize}
              crop={activeDraft.liveCrop}
              titleText={card.text}
              smallText={card.small_text}
              color={card.color ?? preset.color}
              accentColor={card.accent_color ?? preset.accent_color}
              fontFamily={card.font_family ?? preset.font_family}
              needsPerson={preset.needs_person}
              serverPreviewUrl={serverPreview.url}
              serverLoading={serverPreview.loading}
              serverError={serverPreview.error}
            />
          }
        />
      ) : null}
    </>
  );
}

export function CardPictures(props: CardPicturesProps) {
  const { pictures } = props.card;
  const [chosen, setChosen] = useState(0);
  if (pictures.length === 0) return null;
  const index = Math.min(chosen, pictures.length - 1); // another design may have fewer
  return (
    <>
      <h3 className="editor-lib-subheading caps">Gambar</h3>
      <div className="cover-words" role="group" aria-label="Gambar kartu">
        {pictures.map((_, place) => (
          <button
            // A picture is known by its place in the card, and the same one may be used twice.
            key={place}
            type="button"
            className={`editor-btn${place === index ? " is-active" : ""}`}
            aria-pressed={place === index}
            onClick={() => setChosen(place)}
          >
            {`Gambar ${place + 1}`}
          </button>
        ))}
      </div>
      {/* A new one for each place and card, so that a frame that comes late is only used for what it was asked for. */}
      <Picture key={`${props.made} ${index}`} {...props} index={index} base={pictures[index]} />
      {props.bumperPreview?.text_covers_face ? (
        <p className="editor-field-error" role="status">
          Teks menutupi wajah. Geser gambar atau pendekkan teks.
        </p>
      ) : null}
    </>
  );
}
