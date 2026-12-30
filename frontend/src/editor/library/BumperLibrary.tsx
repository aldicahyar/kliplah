import { useRef } from "react";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { SoundAudition } from "../audio/useSoundAudition";
import { hasCardOutro, LABEL_WITHOUT_CARD, presetOf, type BumperPosition, type Bumpers } from "../bumper/bumperDoc";
import type { EditAction, EditDoc } from "../doc";
import { readSourceLabel } from "../sourceLabel";
import { BumperBody, type KnownBumpers } from "./bumper/BumperBody";
import type { BumperLink } from "./bumper/bumperLink";
import { useSaveOnClose } from "./useSaveOnClose";

export type { BumperLink };

const POSITIONS: ReadonlyArray<{ id: BumperPosition; label: string }> = [
  { id: "intro", label: "Intro" },
  { id: "outro", label: "Outro" },
];

export interface BumperLibraryProps extends BumperLink {
  clipId: string;
  /** Null for a compilation. */
  projectId: string | null;
  doc: EditDoc;
  clipS: number;
  projectStyle: Record<string, unknown>;
  locked: boolean;
  playerTime: number;
  playing: boolean;
  sounds: SoundCatalog;
  audition: SoundAudition;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

function contentName(bumpers: Bumpers | null, position: BumperPosition): string {
  const bumper = bumpers?.[position] ?? null;
  if (bumper === null) return "Tidak ada";
  if (bumper.kind === "kartu") return presetOf(bumper).label;
  return bumper.kind === "video" ? "Video" : "Cuplikan";
}

export function BumperLibrary({ projectId, ...props }: BumperLibraryProps) {
  const { doc, projectStyle, locked, position, onPosition, commit, flushNow } = props;
  const knownRef = useRef<Record<BumperPosition, KnownBumpers>>({ intro: {}, outro: {} });
  // Saved at once: when the whole editor closes, it no longer waits for the last change.
  useSaveOnClose(() => {
    commit();
    void flushNow();
  });

  if (projectId === null) {
    return (
      <div className="editor-lib-section">
        <h2 className="editor-lib-heading caps">Bumper</h2>
        <p className="key-footnote">Bumper hanya bisa dipasang di klip dari satu project.</p>
      </div>
    );
  }
  const { timing } = readSourceLabel(doc.style, projectStyle);
  const labelLeft = doc.source_label_on && timing === "outro" && !hasCardOutro(doc.bumpers);

  return (
    <fieldset className="cover-panel editor-lib-section" disabled={locked}>
      <h2 className="editor-lib-heading caps">Bumper</h2>
      <div className="bumper-positions" role="group" aria-label="Letak bumper">
        {POSITIONS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className={`editor-btn${position === id ? " is-active" : ""}`}
            aria-label={`${label}: ${contentName(doc.bumpers, id)}`}
            aria-pressed={position === id}
            onClick={() => {
              commit(); // a slider may still be waiting, and its place is about to go
              onPosition(id);
            }}
          >
            <span>{label}</span>
            <span className="bumper-position-content">{contentName(doc.bumpers, id)}</span>
          </button>
        ))}
      </div>
      {labelLeft ? <p className="key-footnote">{LABEL_WITHOUT_CARD}</p> : null}
      {/* A new one for each place: what was on its way for the intro must not land in the outro. */}
      <BumperBody key={position} {...props} link={props} known={knownRef.current[position]} />
    </fieldset>
  );
}
