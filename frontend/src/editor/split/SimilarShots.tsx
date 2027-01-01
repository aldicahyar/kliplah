import { useState } from "react";
import { formatClock } from "../../lib/subtitleEdit";
import type { SplitOffer } from "./splitTargets";

export interface SimilarShotsProps {
  /** `null` while the clip is being searched. */
  offers: SplitOffer[] | null;
  error: string | null;
  isTicked: (offer: SplitOffer) => boolean;
  onTick: (offers: SplitOffer[], ticked: boolean) => void;
  onRetry: () => void;
  /** Split the whole part without knowing its camera pictures; absent while too few people are picked. */
  onApplyPart?: () => void;
}

function OfferList({ offers, isTicked, onTick }: Pick<SimilarShotsProps, "isTicked" | "onTick"> & { offers: SplitOffer[] }) {
  return (
    <ul className="split-offers">
      {offers.map((offer) => (
        <li key={offer.id}>
          <label className="split-offer">
            {offer.pictureUrl ? <img src={offer.pictureUrl} alt="" loading="lazy" /> : <span className="split-offer-blank" />}
            <span className="split-offer-line">
              <input
                type="checkbox"
                checked={isTicked(offer)}
                onChange={(event) => onTick([offer], event.target.checked)}
              />
              <span className="tabular">{formatClock(offer.at)}</span>
            </span>
            <span className="key-footnote">{offer.layoutLabel}</span>
            {offer.note ? <span className="key-footnote">{offer.note}</span> : null}
          </label>
        </li>
      ))}
    </ul>
  );
}

/** The other camera pictures of the clip the same people can be used on. */
export function SimilarShots({ offers, error, isTicked, onTick, onRetry, onApplyPart }: SimilarShotsProps) {
  const [isShowingOthers, setShowingOthers] = useState(false);
  if (error !== null) {
    return (
      <section className="split-similar" aria-label="Gambar serupa">
        <p role="alert" className="editor-field-error">{error}</p>
        <div className="split-similar-actions">
          <button type="button" className="editor-btn" onClick={onRetry}>Coba lagi</button>
          <button type="button" className="editor-btn" disabled={!onApplyPart} onClick={onApplyPart}>
            Pakai di bagian ini saja
          </button>
        </div>
      </section>
    );
  }
  if (offers === null) {
    return (
      <section className="split-similar" aria-label="Gambar serupa">
        <p role="status" className="key-footnote">Mencari pergantian kamera...</p>
      </section>
    );
  }
  const similar = offers.filter((offer) => offer.similar);
  const others = offers.filter((offer) => !offer.similar);
  return (
    <section className="split-similar" aria-label="Gambar serupa">
      <div className="split-similar-head">
        {similar.length > 0 ? (
          <h3>{`Pakai juga di gambar serupa (${similar.length})`}</h3>
        ) : (
          <p className="key-footnote">Tidak ada gambar serupa di klip ini.</p>
        )}
        <div className="split-similar-actions">
          {similar.length > 0 ? (
            <button type="button" className="editor-btn" onClick={() => onTick(similar, true)}>Pilih semua</button>
          ) : null}
          {offers.some(isTicked) ? (
            <button type="button" className="editor-btn" onClick={() => onTick(offers, false)}>Kosongkan</button>
          ) : null}
          {others.length > 0 ? (
            <button
              type="button"
              className="editor-btn"
              aria-expanded={isShowingOthers}
              onClick={() => setShowingOthers((shown) => !shown)}
            >
              Tampilkan gambar lain
            </button>
          ) : null}
        </div>
      </div>
      {similar.length > 0 ? <OfferList offers={similar} isTicked={isTicked} onTick={onTick} /> : null}
      {isShowingOthers && others.length > 0 ? (
        <OfferList offers={others} isTicked={isTicked} onTick={onTick} />
      ) : null}
    </section>
  );
}
