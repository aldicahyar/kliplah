import { useState } from "react";
import type { CoverPreviewState } from "./useCoverPreview";

export type CoverView = "cover" | "video";

const VIEWS: ReadonlyArray<{ id: CoverView; label: string }> = [
  { id: "cover", label: "Sampul" },
  { id: "video", label: "Video" },
];

export interface CoverStageProps {
  state: CoverPreviewState;
  needsFrame: boolean;
  view: CoverView;
  onView: (view: CoverView) => void;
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
      <p className="cover-stage-note" role="status">
        {busy ? "Menyusun sampul..." : null}
      </p>
      {error !== null ? (
        <div className="cover-stage-error" role="alert">
          <span>{error}</span>
          <button type="button" className="editor-btn" onClick={retry}>
            Coba lagi
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Lies over the video, which keeps its place and its moment underneath. */
export function CoverStage({ state, needsFrame, view, onView }: CoverStageProps) {
  return (
    <>
      <div className="cover-stage-switch" role="group" aria-label="Tampilan panggung">
        {VIEWS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className={`editor-btn${view === id ? " is-active" : ""}`}
            aria-pressed={view === id}
            onClick={() => onView(id)}
          >
            {label}
          </button>
        ))}
      </div>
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
