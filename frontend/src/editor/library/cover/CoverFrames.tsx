import { usePinFrame, type CoverCandidate, type CoverMaterials } from "../../../api/cover";
import type { ClipPiece } from "../../../api/clips";
import { formatClock } from "../../../lib/format";
import { canvasFor } from "../../canvas";
import { frameTime, type CoverBase } from "../../cover/coverDoc";
import { CoverError, CoverStatus } from "./CoverNotes";
import { useCoverTask } from "./useCoverTask";
import { sameCrop } from "./useFreeCropDraft";

export interface CoverFramesProps {
  clipId: string;
  /** The picture in use now, if any. */
  current: CoverBase | null;
  pieces: ClipPiece[];
  aspect: string;
  frames: CoverMaterials["frames"] | undefined;
  unreachable: boolean;
  disablePlayerFrame?: boolean;
  playerFramePending?: boolean;
  playerFrameError?: string | null;
  onUsePlayerFrame: () => void;
  onPick: (base: CoverBase) => void;
  /** Also when the picture in use is picked again. */
  onShow: () => void;
}

interface CandidatesProps extends Pick<CoverFramesProps, "current" | "pieces" | "aspect" | "onPick" | "onShow"> {
  items: CoverCandidate[];
  pinPending: boolean;
  onTogglePin: (item: CoverCandidate) => void;
}

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M9.8 2.2L13.8 6.2L12.6 7.4L11.2 6.8L8.4 9.6L9 11L7.8 12.2L5.2 9.6L2.4 13.6L6.4 10.8L3.8 8.2L5 7L6.4 7.6L9.2 4.8L8.6 3.4L9.8 2.2Z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The frames found so far; one whose moment was trimmed away is left out. */
function Candidates({ items, current, pieces, aspect, pinPending, onTogglePin, onPick, onShow }: CandidatesProps) {
  const { width, height } = canvasFor(aspect);
  const shown = items.flatMap((item) => {
    const time = frameTime(item.base, pieces);
    return time === null ? [] : [{ item, time }];
  });
  if (shown.length === 0) return null;

  const pinnedCount = shown.filter(({ item }) => item.pinned).length;
  const inUse = (item: CoverCandidate) =>
    current?.kind === "frame" &&
    current.project_id === item.base.project_id &&
    current.source_t === item.base.source_t &&
    sameCrop(current.crop, item.base.crop);
  const pick = (item: CoverCandidate) => {
    // Picking the frame in use again would throw away how the user placed it.
    if (!inUse(item)) onPick(item.base);
    onShow();
  };

  return (
    <>
      {pinnedCount > 0 ? <p className="cover-pin-count key-footnote">{`${pinnedCount} di-pin`}</p> : null}
      <div className={`cover-tiles${width > height ? " is-wide" : ""}`} role="group" aria-label="Pilihan frame">
        {shown.map(({ item, time }) => {
          const clock = formatClock(time);
          // Backend _candidate_out returns full-frame object_x/object_y even for already-cropped thumbnails.
          const objectPosition =
            item.base.crop != null ? "50% 50%" : `${item.object_x * 100}% ${item.object_y * 100}%`;
          const pinLabel = item.pinned ? `Lepas sematan frame ${clock}` : `Sematkan frame ${clock}`;
          return (
            <div key={item.id} className={`cover-tile-wrap${item.pinned ? " is-pinned" : ""}`}>
              <button
                type="button"
                className="cover-tile"
                aria-label={`Frame ${clock}`}
                aria-pressed={inUse(item)}
                onClick={() => pick(item)}
              >
                <img
                  src={item.url}
                  alt=""
                  draggable={false}
                  style={{ aspectRatio: `${width} / ${height}`, objectPosition }}
                />
                <span aria-hidden="true">{clock}</span>
              </button>
              <button
                type="button"
                className={`cover-pin-btn${item.pinned ? " is-pinned" : ""}`}
                aria-pressed={item.pinned}
                aria-label={pinLabel}
                title={item.pinned ? "Lepas sematan frame" : "Sematkan frame"}
                disabled={pinPending}
                onClick={() => onTogglePin(item)}
              >
                <PinIcon filled={item.pinned} />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function CoverFrames({
  clipId,
  current,
  pieces,
  aspect,
  frames,
  unreachable,
  disablePlayerFrame = false,
  playerFramePending = false,
  playerFrameError = null,
  onUsePlayerFrame,
  onPick,
  onShow,
}: CoverFramesProps) {
  const search = useCoverTask({
    clipId, job: "frames", part: frames, unreachable, stoppedText: "Pencarian terhenti. Coba lagi.",
  });
  const pinFrame = usePinFrame(clipId);

  const togglePin = (item: CoverCandidate) => {
    pinFrame.mutate({ candidate_id: item.id, pinned: !item.pinned });
  };

  return (
    <>
      <button type="button" className="editor-btn" disabled={search.running} onClick={search.start}>
        {frames && frames.items.length > 0 ? "Cari frame lain" : "Cari frame"}
      </button>
      <CoverStatus text={search.running ? "Mencari frame..." : null} />
      <CoverError text={search.error} />
      <Candidates
        items={frames?.items ?? []}
        current={current}
        pieces={pieces}
        aspect={aspect}
        pinPending={pinFrame.isPending}
        onTogglePin={togglePin}
        onPick={onPick}
        onShow={onShow}
      />
      <CoverError text={pinFrame.error?.message ?? null} />
      <button
        type="button"
        className="editor-btn"
        disabled={disablePlayerFrame || playerFramePending}
        onClick={onUsePlayerFrame}
      >
        Pakai frame di posisi pemutar
      </button>
      <CoverStatus text={playerFramePending ? "Menyiapkan frame..." : null} />
      <CoverError text={playerFrameError} />
    </>
  );
}
