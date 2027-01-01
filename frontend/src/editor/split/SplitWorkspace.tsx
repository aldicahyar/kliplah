import { useMemo, useRef, useState } from "react";
import type { CoverFrame } from "../../api/cover";
import { useSplitPeople } from "../../api/split";
import type { LayoutSegment } from "../../lib/layoutEdit";
import { MIN_PEOPLE, personCrop, type FaceBox, type SplitPerson } from "../../lib/peopleSplit";
import { isTooShort, type TimeRange } from "../../lib/splitApply";
import type { OutputCanvas } from "../canvas";
import { SimilarShots } from "./SimilarShots";
import { SplitPeopleList } from "./SplitPeopleList";
import { SplitPicture } from "./SplitPicture";
import { SplitResult } from "./SplitResult";
import { draftParts } from "./splitDraft";
import { splitTargets, type SplitOffer } from "./splitTargets";
import { useSplitDraft } from "./useSplitDraft";
import type { ShotSearch } from "./useShotSearch";

export interface SplitWorkspaceProps {
  clipId: string;
  frame: CoverFrame;
  part: TimeRange;
  segments: LayoutSegment[];
  at: number;
  initial: SplitPerson[];
  outputCanvas: OutputCanvas;
  search: ShotSearch;
  onApply: (people: SplitPerson[], ranges: TimeRange[]) => void;
  onClose: () => void;
  onPictureError: () => void;
}

const NO_FACES: FaceBox[] = [];
const MIDDLE = { x: 0.5, y: 0.5 };
const TOO_BRIEF = "Gambar ini terlalu singkat untuk dibagi. Tutup jendela, geser pemutar, lalu buka lagi.";

/** The last part of its address names a source picture on the server. */
function pictureKey(url: string): string {
  return url.split("?")[0].split("/").pop() ?? "";
}

/** Everything in the split window that needs the picture. */
export function SplitWorkspace({
  clipId,
  frame,
  part,
  segments,
  at,
  initial,
  outputCanvas,
  search,
  onApply,
  onClose,
  onPictureError,
}: SplitWorkspaceProps) {
  const pictureRef = useRef<HTMLDivElement | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  /** Only what the user changed, so that a new answer of the server leaves it alone. */
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const src = useMemo(() => ({ width: frame.source_w, height: frame.source_h }), [frame.source_w, frame.source_h]);
  const peopleQuery = useSplitPeople(clipId, pictureKey(frame.source_url));
  const faces = peopleQuery.data?.faces ?? NO_FACES;
  const draft = useSplitDraft({ initial, src, canvas: outputCanvas, faces });
  const { people } = draft;
  const crops = useMemo(() => {
    const parts = draftParts(people.length, outputCanvas);
    return people.map((person, i) => personCrop(person, parts[i], src));
  }, [people, outputCanvas, src]);
  const { shots } = search;
  const targets = useMemo(
    () => (shots ? splitTargets({ shots, segments, part, at, initial }) : null),
    [shots, segments, part, at, initial],
  );

  const isTicked = (offer: SplitOffer) => ticks.get(offer.id) ?? offer.checked;
  const tick = (offers: SplitOffer[], ticked: boolean) =>
    setTicks((prev) => new Map([...prev, ...offers.map((offer) => [offer.id, ticked] as const)]));
  const ticked = targets?.offers.filter(isTicked) ?? [];
  const hasPeople = people.length >= MIN_PEOPLE;
  const own = targets?.own ?? part;
  const isTooBrief = isTooShort(own.end - own.start);
  const canApply = hasPeople && !isTooBrief;

  const removePerson = (index: number) => {
    draft.remove(index);
    // The button that had the focus goes with the row.
    pictureRef.current?.focus();
  };

  return (
    <>
      <div className="split-body">
        <div className="split-main">
          <SplitPicture
            pictureRef={pictureRef}
            url={frame.source_url}
            src={src}
            faces={faces}
            crops={crops}
            draft={draft}
            onLoad={setImage}
            onError={onPictureError}
          />
          <div className="split-under">
            <button type="button" className="editor-btn" onClick={() => draft.add(MIDDLE, null)}>
              Tambah orang di tengah
            </button>
            <p role="status" className="key-footnote">
              {peopleQuery.isPending ? "Mencari orang..." : null}
              {!peopleQuery.isPending && faces.length === 0
                ? "Orang tidak terdeteksi. Klik langsung di gambar."
                : null}
            </p>
          </div>
          <p role="status" className="split-message">{isTooBrief ? TOO_BRIEF : draft.message}</p>
          <SplitPeopleList
            people={people}
            ids={draft.ids}
            onZoom={draft.zoom}
            onMove={draft.move}
            onRemove={removePerson}
          />
        </div>
        <SplitResult image={image} people={people} src={src} outputCanvas={outputCanvas} />
      </div>
      <SimilarShots
        offers={targets?.offers ?? null}
        error={search.error}
        isTicked={isTicked}
        onTick={tick}
        onRetry={search.retry}
        onApplyPart={canApply ? () => onApply(people, [part]) : undefined}
      />
      <footer className="split-footer">
        <button type="button" className="btn-outline" onClick={onClose}>
          Batal
        </button>
        <button
          type="button"
          className="btn-signal"
          disabled={!canApply || !targets}
          onClick={() => {
            if (targets) onApply(people, [targets.own, ...ticked.flatMap((offer) => offer.ranges)]);
          }}
        >
          {targets ? `Pakai di ${ticked.length + 1} gambar` : "Pakai"}
        </button>
      </footer>
    </>
  );
}
