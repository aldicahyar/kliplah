import { useEffect } from "react";

/** Moves pagination back to the last existing page after deletions shrink `totalPages`. */
export function useClampPage(
  page: number,
  totalPages: number | undefined,
  setPage: (page: number) => void,
): void {
  useEffect(() => {
    if (totalPages === undefined) return;
    const maxPage = Math.max(1, totalPages);
    if (page > maxPage) {
      setPage(maxPage);
    }
  }, [page, setPage, totalPages]);
}
