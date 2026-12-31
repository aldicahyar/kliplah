import type { MarkedRanges } from "../keyword/titleMarks";

interface Piece {
  /** Position in `text`, counted in characters. */
  start: number;
  text: string;
  marked: boolean;
}

/** `text` cut where the color changes; a space takes the color of the letter before it. */
function coloredPieces(text: string, { ranges }: MarkedRanges): Piece[] {
  const pieces: Piece[] = [];
  let letter = 0;
  Array.from(text).forEach((char, start) => {
    const last = pieces[pieces.length - 1];
    const isSpace = /\s/.test(char);
    const marked = isSpace ? (last?.marked ?? false) : ranges.some(([from, to]) => letter >= from && letter < to);
    if (!isSpace) letter += 1;
    if (last?.marked === marked) last.text += char;
    else pieces.push({ start, text: char, marked });
  });
  return pieces;
}

/** A title, or the start of one, with its marked words in the second color. */
export function MarkedText({ text, marks }: { text: string; marks: MarkedRanges | null }) {
  if (!marks) return <>{text}</>;
  return (
    <>
      {coloredPieces(text, marks).map((piece) =>
        piece.marked ? (
          <span key={piece.start} data-marked="" style={{ color: marks.color }}>
            {piece.text}
          </span>
        ) : (
          piece.text
        ),
      )}
    </>
  );
}
