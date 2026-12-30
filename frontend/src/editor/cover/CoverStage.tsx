import { useState } from "react";
import { StageNotes, StageSwitch } from "./StageParts";
import type { CoverPreviewState } from "./useCoverPreview";
import type { StageView } from "./useStageView";

const VIEWS: ReadonlyArray<{ id: StageView; label: string }> = [
  { id: "cover", label: "Sampul" },
  { id: "video", label: "Video" },
];

export interface CoverStageProps {
  state: CoverPreviewState;
  needsFrame: boolean;
  view: StageView;
  onView: (view: StageView) => void;
}

/** The picture drawn by the server; the old one stays until the new one has arrived. */
function CoverPicture({ state }: { state: CoverPreviewState }) {
  const url = state.preview?.url ?? null;
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const broken = url !== null && url === brokenUrl;
  const error = state.error ?? (broken && !state.loading ? "Gambar sampul gagal dimuat." : null);
  const busy = error === null && (state.loading || url !== loadedUrl);

  const retry = () => {
    setBrokenUrl(null);
    setTries((n) => n + 1); // a new element, because the address of the picture may be the same
    state.retry();
  };

  return (
    <div className="cover-stage-picture" aria-busy={busy}>
      {url !== null ? (
        <img
          key={tries}
          src={url}
          alt="Pratinjau sampul"
          className={broken ? "is-broken" : undefined}
          draggable={false}
          onLoad={() => setLoadedUrl(url)}
          onError={() => setBrokenUrl(url)}
        />
      ) : null}
      <StageNotes busyText={busy ? "Menyusun sampul..." : null} error={error} onRetry={retry} />
    </div>
  );
}

/** Lies over the video, which keeps its place and its moment underneath. */
export function CoverStage({ state, needsFrame, view, onView }: CoverStageProps) {
  return (
    <>
      <StageSwitch views={VIEWS} view={view} onView={onView} />
      {view === "cover" ? (
        <div className="cover-stage">
          {needsFrame ? (
            <p className="cover-stage-message">Momen sampul sudah terpangkas dari klip. Pilih frame lagi.</p>
          ) : (
            <CoverPicture state={state} />
          )}
        </div>
      ) : null}
    </>
  );
}
