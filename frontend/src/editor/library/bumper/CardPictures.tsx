import { useState } from "react";
import type { ClipPiece } from "../../../api/clips";
import type { BumperPreview } from "../../../api/bumper";
import type { CardBumper } from "../../bumper/bumperDoc";
import type { CoverBase } from "../../cover/coverDoc";
import { CoverFrames } from "../cover/CoverFrames";
import { CoverFraming } from "../cover/CoverFraming";
import { CoverError } from "../cover/CoverNotes";
import { ImageUploads } from "../cover/ImageUploads";
import { useFreshMaterials } from "../cover/useFreshMaterials";
import { useOpenRef } from "../useOpenRef";
import type { BumperEdit } from "./bumperEdit";

export interface CardPicturesProps extends BumperEdit {
  card: CardBumper;
  /** Goes up with every new card. */
  made: number;
  clipId: string;
  pieces: ClipPiece[];
  aspect: string;
  updatedAt: string;
  playerTime: number;
  bumperPreview: Pick<BumperPreview, "text_covers_face" | "pictures"> | null;
  onShow: () => void;
}

interface PictureProps extends CardPicturesProps {
  index: number;
  base: CoverBase;
}

/** Everything about one picture of the card: where it comes from and how it lies. */
function Picture({
  index, base, clipId, pieces, aspect, updatedAt, playerTime, bumperPreview, position, dispatch, preview, commit, onShow,
}: PictureProps) {
  const { data, isError, error } = useFreshMaterials(clipId, updatedAt);
  const [ownOpen, setOwnOpen] = useState(false);
  const openRef = useOpenRef();
  const picking = {
    current: base,
    onPick: (picked: CoverBase) => {
      if (openRef.current) dispatch({ type: "setBumperPicture", position, index, base: picked });
    },
    onShow: () => {
      if (openRef.current) onShow();
    },
  };
  return (
    <>
      <CoverError text={error?.message ?? null} />
      <CoverFrames
        {...picking}
        clipId={clipId}
        unreachable={isError}
        pieces={pieces}
        aspect={aspect}
        frames={data?.frames}
        playerTime={playerTime}
      />
      <button type="button" className="editor-btn" aria-expanded={ownOpen} onClick={() => setOwnOpen((was) => !was)}>
        Pakai gambar sendiri
      </button>
      {ownOpen ? (
        <div className="cover-own">
          <ImageUploads {...picking} />
        </div>
      ) : null}
      <CoverFraming
        base={base}
        place={bumperPreview?.pictures[index] ?? null}
        onMove={(patch) => preview({ type: "patchBumperPicture", position, index, patch })}
        onCommit={commit}
      />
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
