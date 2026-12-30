import { useFrameAt, type CoverCandidate, type CoverMaterials } from "../../../api/cover";
import type { ClipPiece } from "../../../api/clips";
import { formatClock } from "../../../lib/format";
import { canvasFor } from "../../canvas";
import { frameTime, type CoverSpec } from "../../cover/coverDoc";
import type { EditAction } from "../../doc";
import { CoverError, CoverStatus } from "./CoverNotes";
import { useCoverTask } from "./useCoverTask";

export interface CoverFramesProps {
  clipId: string;
  cover: CoverSpec | null;
  pieces: ClipPiece[];
  aspect: string;
  frames: CoverMaterials["frames"] | undefined;
  unreachable: boolean;
  playerTime: number;
  dispatch: (action: EditAction) => void;
  onShowCover: () => void;
}

interface CandidatesProps extends Pick<CoverFramesProps, "cover" | "pieces" | "aspect" | "dispatch" | "onShowCover"> {
  items: CoverCandidate[];
}

/** The frames found so far; one whose moment was trimmed away is left out. */
function Candidates({ items, cover, pieces, aspect, dispatch, onShowCover }: CandidatesProps) {
  const { width, height } = canvasFor(aspect);
  const shown = items.flatMap((item) => {
    const time = frameTime(item.base, pieces);
    return time === null ? [] : [{ item, time }];
  });
  if (shown.length === 0) return null;

  const inUse = (item: CoverCandidate) =>
    cover?.base.kind === "frame" &&
    cover.base.project_id === item.base.project_id &&
    cover.base.source_t === item.base.source_t;
  const pick = (item: CoverCandidate) => {
    // Picking the frame in use again would throw away how the user placed it.
    if (!inUse(item)) dispatch({ type: "setCoverBase", base: item.base });
    onShowCover();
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
  clipId, cover, pieces, aspect, frames, unreachable, playerTime, dispatch, onShowCover,
}: CoverFramesProps) {
  const search = useCoverTask({
    clipId, job: "frames", part: frames, unreachable, stoppedText: "Pencarian terhenti. Coba lagi.",
  });
  const atPlayer = useFrameAt(clipId);

  // These callbacks do not run once the panel is gone, so a late frame never lands in another clip.
  const usePlayerFrame = () =>
    atPlayer.mutate(playerTime, {
      onSuccess: (base) => {
        dispatch({ type: "setCoverBase", base });
        onShowCover();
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
        cover={cover}
        pieces={pieces}
        aspect={aspect}
        dispatch={dispatch}
        onShowCover={onShowCover}
      />
      <button type="button" className="editor-btn" disabled={atPlayer.isPending} onClick={usePlayerFrame}>
        Pakai frame di posisi pemutar
      </button>
      <CoverStatus text={atPlayer.isPending ? "Menyiapkan frame..." : null} />
      <CoverError text={atPlayer.error?.message ?? null} />
    </>
  );
}
