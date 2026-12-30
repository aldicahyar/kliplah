import { useFrameAt, type CoverCandidate, type CoverMaterials } from "../../../api/cover";
import type { ClipPiece } from "../../../api/clips";
import { formatClock } from "../../../lib/format";
import { canvasFor } from "../../canvas";
import { frameTime, type CoverBase } from "../../cover/coverDoc";
import { CoverError, CoverStatus } from "./CoverNotes";
import { useCoverTask } from "./useCoverTask";

export interface CoverFramesProps {
  clipId: string;
  /** The picture in use now, if any. */
  current: CoverBase | null;
  pieces: ClipPiece[];
  aspect: string;
  frames: CoverMaterials["frames"] | undefined;
  unreachable: boolean;
  playerTime: number;
  onPick: (base: CoverBase) => void;
  /** Also when the picture in use is picked again. */
  onShow: () => void;
}

interface CandidatesProps extends Pick<CoverFramesProps, "current" | "pieces" | "aspect" | "onPick" | "onShow"> {
  items: CoverCandidate[];
}

/** The frames found so far; one whose moment was trimmed away is left out. */
function Candidates({ items, current, pieces, aspect, onPick, onShow }: CandidatesProps) {
  const { width, height } = canvasFor(aspect);
  const shown = items.flatMap((item) => {
    const time = frameTime(item.base, pieces);
    return time === null ? [] : [{ item, time }];
  });
  if (shown.length === 0) return null;

  const inUse = (item: CoverCandidate) =>
    current?.kind === "frame" &&
    current.project_id === item.base.project_id &&
    current.source_t === item.base.source_t;
  const pick = (item: CoverCandidate) => {
    // Picking the frame in use again would throw away how the user placed it.
    if (!inUse(item)) onPick(item.base);
    onShow();
  };

  return (
    <div className={`cover-tiles${width > height ? " is-wide" : ""}`} role="group" aria-label="Pilihan frame">
      {shown.map(({ item, time }) => (
        <button
          key={item.id}
          type="button"
          className="cover-tile"
          aria-label={`Frame ${formatClock(time)}`}
          aria-pressed={inUse(item)}
          onClick={() => pick(item)}
        >
          <img
            src={item.url}
            alt=""
            draggable={false}
            style={{
              aspectRatio: `${width} / ${height}`,
              objectPosition: `${item.object_x * 100}% ${item.object_y * 100}%`,
            }}
          />
          <span aria-hidden="true">{formatClock(time)}</span>
        </button>
      ))}
    </div>
  );
}

export function CoverFrames({
  clipId, current, pieces, aspect, frames, unreachable, playerTime, onPick, onShow,
}: CoverFramesProps) {
  const search = useCoverTask({
    clipId, job: "frames", part: frames, unreachable, stoppedText: "Pencarian terhenti. Coba lagi.",
  });
  const atPlayer = useFrameAt(clipId);

  // These callbacks do not run once the panel is gone, so a late frame never lands in another clip.
  const usePlayerFrame = () =>
    atPlayer.mutate(playerTime, {
      onSuccess: (base) => {
        onPick(base);
        onShow();
      },
    });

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
        onPick={onPick}
        onShow={onShow}
      />
      <button type="button" className="editor-btn" disabled={atPlayer.isPending} onClick={usePlayerFrame}>
        Pakai frame di posisi pemutar
      </button>
      <CoverStatus text={atPlayer.isPending ? "Menyiapkan frame..." : null} />
      <CoverError text={atPlayer.error?.message ?? null} />
    </>
  );
}
