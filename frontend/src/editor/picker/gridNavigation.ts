/** Index the focus moves to inside a tile grid, or null when the key is not a grid key. */
export function nextGridIndex(
  current: number,
  key: string,
  count: number,
  columns: number,
): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  switch (key) {
    case "ArrowRight":
      return Math.min(last, current + 1);
    case "ArrowLeft":
      return Math.max(0, current - 1);
    case "ArrowDown":
      return current + columns <= last ? current + columns : current;
    case "ArrowUp":
      return current - columns >= 0 ? current - columns : current;
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}
