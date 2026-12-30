import { useId, useRef, useState } from "react";
import { useVideoAssets } from "../../../api/system";
import type { SoundCatalog } from "../../audio/soundCatalog";
import type { SoundAudition } from "../../audio/useSoundAudition";
import { BUMPER_TABLE, tidiedBumper, wholeTenths, type BumperKind, type BumperSpec } from "../../bumper/bumperDoc";
import { deepEqual, type EditDoc } from "../../doc";
import type { BumperEdit } from "./bumperEdit";
import type { BumperLink } from "./bumperLink";
import { BumperTiming } from "./BumperTiming";
import { CardPanel } from "./CardPanel";
import { SavedBumpers } from "./SavedBumpers";
import { SuggestionNotes } from "./SuggestionNotes";
import { TeaserPanel } from "./TeaserPanel";
import { useCardSuggestion } from "./useCardSuggestion";
import { VideoBumperPanel } from "./VideoBumperPanel";

export type KnownBumpers = Partial<Record<BumperKind, BumperSpec>>;

const { limits } = BUMPER_TABLE;
const KINDS: ReadonlyArray<{ id: BumperKind | null; label: string }> = [
  { id: null, label: "Tidak ada" },
  { id: "kartu", label: "Kartu" },
  { id: "video", label: "Video" },
  { id: "cuplikan", label: "Cuplikan" },
];

export interface BumperBodyProps extends BumperEdit {
  clipId: string;
  doc: EditDoc;
  clipS: number;
  projectStyle: Record<string, unknown>;
  locked: boolean;
  playerTime: number;
  playing: boolean;
  sounds: SoundCatalog;
  audition: SoundAudition;
  link: BumperLink;
  /** What this place held earlier while the menu was open, one of each kind. */
  known: KnownBumpers;
}

interface KindChoiceProps {
  kinds: typeof KINDS;
  shown: BumperKind | null;
  teaserFits: boolean;
  onChoose: (kind: BumperKind | null) => void;
}

function KindChoice({ kinds, shown, teaserFits, onChoose }: KindChoiceProps) {
  const reasonId = useId();
  return (
    <>
      <div className="cover-words" role="group" aria-label="Jenis bumper">
        {kinds.map(({ id, label }) => {
          const tooShort = id === "cuplikan" && !teaserFits;
          return (
            <button
              key={label}
              type="button"
              className={`editor-btn${shown === id ? " is-active" : ""}`}
              aria-pressed={shown === id}
              aria-describedby={tooShort ? reasonId : undefined}
              disabled={tooShort}
              onClick={() => onChoose(id)}
            >
              {label}
            </button>
          );
        })}
      </div>
      {teaserFits ? null : (
        <p id={reasonId} className="key-footnote">
          Klip terlalu pendek untuk cuplikan.
        </p>
      )}
    </>
  );
}

/** The kind on screen: the one in the clip, or another one the user is looking at without having filled it in yet. */
function useKind({ position, dispatch }: BumperEdit, bumper: BumperSpec | null, known: KnownBumpers) {
  const [looking, setLooking] = useState<{ kind: BumperKind; beside: BumperSpec | null } | null>(null);
  const knownRef = useRef(known);
  if (bumper) knownRef.current[bumper.kind] = bumper;
  // Forgotten for good once the clip changes; otherwise it would be back when Undo brings `beside` back.
  if (looking && !deepEqual(tidiedBumper(looking.beside), tidiedBumper(bumper))) setLooking(null);
  const kind = looking?.kind ?? bumper?.kind ?? null;

  const choose = (next: BumperKind | null) => {
    if (next === null || next === bumper?.kind) {
      setLooking(null);
      if (next === null) dispatch({ type: "setBumper", position, bumper: null });
      return;
    }
    const earlier = knownRef.current[next];
    if (earlier) dispatch({ type: "setBumper", position, bumper: earlier });
    else setLooking({ kind: next, beside: bumper });
  };
  return { kind, choose, stopLooking: () => setLooking(null) };
}

/** Everything about the intro, or everything about the outro. */
export function BumperBody({
  clipId, doc, clipS, projectStyle, locked, playerTime, playing, sounds, audition, link, known, ...edit
}: BumperBodyProps) {
  const { position } = edit;
  const bumper = doc.bumpers?.[position] ?? null;
  const { kind, choose, stopLooking } = useKind(edit, bumper, known);
  const suggestion = useCardSuggestion({
    clipId, position, bumper, locked, dispatch: edit.dispatch,
    onDone: () => {
      stopLooking();
      link.onShowBumper();
    },
  });
  const bumperRef = useRef(bumper);
  bumperRef.current = bumper;
  /** Saving tidies the texts, so what goes to the collection is read after it; the clip tells its own save errors. */
  const settled = async () => {
    edit.commit();
    await link.flushNow();
    return bumperRef.current;
  };
  const videos = useVideoAssets(kind === "video");
  const teaserFits = position === "outro" || clipS >= limits[position][0];
  const videoS =
    (bumper?.kind === "video" && videos.data?.find((asset) => asset.id === bumper.asset_id)?.duration_sec) || null;
  const availableS = bumper?.kind === "cuplikan" ? clipS : videoS;
  const [shortest, limit] = limits[position];
  const longest = availableS === null ? limit : Math.max(shortest, Math.min(limit, wholeTenths(availableS)));
  const timing =
    bumper && bumper.kind === kind ? (
      <BumperTiming
        {...edit}
        bumper={bumper}
        availableS={availableS}
        longest={longest}
        lengthUnknown={bumper.kind === "video" && videoS === null}
      />
    ) : null;

  return (
    <>
      <KindChoice
        kinds={position === "intro" ? KINDS : KINDS.filter(({ id }) => id !== "cuplikan")}
        shown={kind}
        teaserFits={teaserFits}
        onChoose={(next) => {
          if (next !== kind) suggestion.cancel();
          choose(next);
        }}
      />
      <SavedBumpers
        clipId={clipId}
        position={position}
        aspect={doc.aspect}
        sampleRevision={link.sampleRevision}
        bumper={bumper?.kind === kind ? bumper : null}
        settled={settled}
        onUse={(id) => void suggestion.suggest({ kind: "saved", id })}
      >
        <SuggestionNotes of="saved" suggestion={suggestion} />
      </SavedBumpers>
      {kind === "kartu" ? (
        <CardPanel
          {...edit}
          clipId={clipId}
          doc={doc}
          projectStyle={projectStyle}
          bumper={bumper}
          locked={locked}
          playerTime={playerTime}
          sounds={sounds}
          audition={audition}
          link={link}
          suggestion={suggestion}
        >
          {timing}
        </CardPanel>
      ) : null}
      {kind === "video" ? (
        <VideoBumperPanel
          {...edit}
          clipId={clipId}
          video={bumper?.kind === "video" ? bumper : null}
          locked={locked}
          assets={videos.data}
          listError={videos.error?.message ?? null}
          bumperPreview={link.bumperPreview}
          onShow={link.onShowBumper}
        />
      ) : null}
      {kind === "cuplikan" ? (
        <TeaserPanel
          {...edit}
          teaser={bumper?.kind === "cuplikan" ? bumper : null}
          pieces={doc.pieces}
          clipS={clipS}
          playerTime={playerTime}
          playing={playing}
          playFrom={link.playFrom}
          pause={link.pause}
        />
      ) : null}
      {kind === "kartu" ? null : timing}
    </>
  );
}
