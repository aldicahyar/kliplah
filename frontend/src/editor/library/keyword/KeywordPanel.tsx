import type { SubtitleLine } from "../../../api/clips";
import { phrasesOf } from "../../keyword/textMarks";
import type { KeywordStyleControls } from "../../keyword/useKeywordStyle";

export interface KeywordPanelProps {
  subtitles: SubtitleLine[];
  locked: boolean;
  keywords: KeywordStyleControls;
}

/** How many keywords the clip has, and how to get or change them. */
export function KeywordPanel({ subtitles, locked, keywords }: KeywordPanelProps) {
  const count = subtitles.reduce(
    (sum, line) => sum + phrasesOf((line.marks ?? []).map((mark) => mark.i)).length,
    0,
  );
  return (
    <div className="keyword-panel" role="group" aria-label="Kata kunci klip">
      <p className="key-footnote">
        {count > 0
          ? `${count} kata kunci. Klik kata di daftar subtitel untuk mengubahnya.`
          : "Klip ini belum punya kata kunci."}
      </p>
      {count === 0 ? (
        <button
          type="button"
          className="editor-btn"
          disabled={locked || keywords.busy}
          onClick={() => keywords.suggestNow("all")}
        >
          Tandai otomatis
        </button>
      ) : null}
    </div>
  );
}
