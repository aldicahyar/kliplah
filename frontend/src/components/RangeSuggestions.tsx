import { formatTimecode } from "../lib/format";

export interface ChapterSuggestion {
  start: number;
  end: number;
  title?: string;
}

export interface HeatmapSuggestion {
  start: number;
  end: number;
  peak?: number;
}

export interface RangeSuggestionsProps {
  chapters: ChapterSuggestion[];
  heatmapRanges: HeatmapSuggestion[];
  onSelectChapter: (chapter: ChapterSuggestion) => void;
  onSelectHeatmap: (range: HeatmapSuggestion) => void;
}

/** Conditional chapter & heatmap range suggestions (hidden completely when no data exists). */
export function RangeSuggestions({
  chapters,
  heatmapRanges,
  onSelectChapter,
  onSelectHeatmap,
}: RangeSuggestionsProps) {
  const validChapters = chapters.filter(
    (c) => typeof c.start === "number" && typeof c.end === "number" && c.end > c.start,
  );
  const validHeatmap = heatmapRanges.filter(
    (h) => typeof h.start === "number" && typeof h.end === "number" && h.end > h.start,
  );

  if (validChapters.length === 0 && validHeatmap.length === 0) {
    return null;
  }

  return (
    <section className="range-suggestions" aria-label="Saran rentang waktu">
      <div className="caps range-suggestions-head">Saran rentang</div>

      {validChapters.length > 0 ? (
        <div className="range-suggestions-group">
          <span className="key-footnote">Bab video (klik untuk isi rentang &amp; Cari apa?)</span>
          <div className="range-chip-list">
            {validChapters.map((ch, idx) => {
              const span = `${formatTimecode(ch.start)}–${formatTimecode(ch.end)}`;
              return (
                <button
                  key={`${idx}-${ch.start}-${ch.end}`}
                  type="button"
                  className="range-chip"
                  onClick={() => onSelectChapter(ch)}
                >
                  <span className="tabular">{span}</span>
                  {ch.title?.trim() ? <span>{` · ${ch.title.trim()}`}</span> : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {validHeatmap.length > 0 ? (
        <div className="range-suggestions-group">
          <span className="key-footnote">Bagian paling sering diputar ulang</span>
          <div className="range-chip-list">
            {validHeatmap.map((hm, idx) => {
              const span = `${formatTimecode(hm.start)}–${formatTimecode(hm.end)}`;
              return (
                <button
                  key={`${idx}-${hm.start}-${hm.end}`}
                  type="button"
                  className="range-chip"
                  onClick={() => onSelectHeatmap(hm)}
                >
                  {`Bagian ramai ${span}`}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
