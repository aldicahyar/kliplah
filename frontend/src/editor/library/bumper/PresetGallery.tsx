import { useRef, useState, type KeyboardEvent } from "react";
import { presetSampleUrl } from "../../../api/bumper";
import { presetsFor, type BumperPosition, type PresetId } from "../../bumper/bumperDoc";
import { nextGridIndex } from "../../picker/gridNavigation";
import { SampleImage, SampleRetry } from "./SampleImage";
import { useSampleQueue } from "./useSampleQueue";

/** Must match `.bumper-presets` in bumper.css. */
const COLUMNS = 3;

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
  const [focusIndex, setFocusIndex] = useState(() => Math.max(0, presets.findIndex(({ id }) => id === chosen)));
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
  const samples = useSampleQueue(tiles.map(({ url }) => url));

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
            <SampleImage url={url} aspect={aspect} samples={samples} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      <SampleRetry samples={samples} />
    </>
  );
}
