export interface AccentWordsProps {
  words: string[];
  accent: number | null;
  onPick: (accent: number | null) => void;
}

/** Chooses the word that stands out, by its place in the text. */
export function AccentWords({ words, accent, onPick }: AccentWordsProps) {
  return (
    <div className="cover-words" role="group" aria-label="Kata aksen">
      <button
        type="button"
        className={`editor-btn${accent === null ? " is-active" : ""}`}
        aria-pressed={accent === null}
        onClick={() => onPick(null)}
      >
        Tanpa aksen
      </button>
      {words.map((word, index) => (
        <button
          // The same word may occur twice, and its place is what is stored.
          key={index}
          type="button"
          className={`editor-btn${accent === index ? " is-active" : ""}`}
          aria-pressed={accent === index}
          onClick={() => onPick(index)}
        >
          {word}
        </button>
      ))}
    </div>
  );
}
