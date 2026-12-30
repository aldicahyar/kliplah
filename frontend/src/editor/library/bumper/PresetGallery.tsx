import { useRef, useState, type KeyboardEvent } from "react";
import { presetSampleUrl } from "../../../api/bumper";
import { canvasFor } from "../../canvas";
import { presetsFor, type BumperPosition, type PresetId } from "../../bumper/bumperDoc";
import { nextGridIndex } from "../../picker/gridNavigation";

/** Must match `.bumper-presets` in bumper.css. */
const COLUMNS = 3;
/** The server draws two at a time; more questions would only hold up the browser's other ones. */
const SAMPLES_AT_ONCE = 2;

export interface PresetGalleryProps {
  clipId: string;
  position: BumperPosition;
  aspect: string;
  sampleRevision: string;
  chosen: PresetId | null;
  onPick: (preset: PresetId) => void;
}

/** The designs, each drawn with pictures of this clip. */
export function PresetGallery({ clipId, position, aspect, sampleRevision, chosen, onPick }: PresetGalleryProps) {
  const presets = presetsFor(position);
  const { width, height } = canvasFor(aspect);
  const [focusIndex, setFocusIndex] = useState(() => Math.max(0, presets.findIndex(({ id }) => id === chosen)));
  /** Addresses that were answered, and whether with a picture. */
  const [answers, setAnswers] = useState<ReadonlyMap<string, "ok" | "broken">>(new Map());
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const next = nextGridIndex(focusIndex, event.key, presets.length, COLUMNS);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation(); // the editor would move the player with the same keys
    setFocusIndex(next);
    tileRefs.current[next]?.focus();
  };
  const tiles = presets.map((preset) => ({ ...preset, url: presetSampleUrl(clipId, preset.id, sampleRevision) }));
  const asked = tiles.filter(({ url }) => answers.has(url)).length + SAMPLES_AT_ONCE;
  const answer = (url: string, how: "ok" | "broken") => setAnswers((prev) => new Map(prev).set(url, how));
  const anyBroken = tiles.some(({ url }) => answers.get(url) === "broken");
  const askAgain = () => setAnswers((prev) => new Map([...prev].filter(([, how]) => how === "ok")));

  return (
    <>
      <div className="bumper-presets" role="radiogroup" aria-label="Preset kartu" onKeyDown={handleKeyDown}>
        {tiles.map(({ id, label, url }, index) => (
          <button
            key={id}
            ref={(el) => {
              tileRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={id === chosen}
            tabIndex={index === focusIndex ? 0 : -1}
            className="cover-tile"
            onFocus={() => setFocusIndex(index)}
            onClick={() => onPick(id)}
          >
            <span className="bumper-preset-sample" style={{ aspectRatio: `${width} / ${height}` }}>
              {index < asked && answers.get(url) !== "broken" ? (
                <img
                  src={url}
                  alt=""
                  loading="lazy"
                  draggable={false}
                  style={{ aspectRatio: `${width} / ${height}` }}
                  onLoad={() => answer(url, "ok")}
                  onError={() => answer(url, "broken")}
                />
              ) : null}
            </span>
            <span>{label}</span>
          </button>
        ))}
      </div>
      {anyBroken ? (
        <button type="button" className="editor-btn" onClick={askAgain}>
          Muat ulang contoh
        </button>
      ) : null}
    </>
  );
}
