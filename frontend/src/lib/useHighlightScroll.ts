import { useEffect, useRef } from "react";
import { fetchClips, type FetchClipsParams } from "../api/clips";

/** Automatically advances pagination to whichever page contains `highlightId` if absent from the active page. */
export function useLocateHighlightPage(options: {
  highlightId: string | null;
  items: Array<{ id: string }>;
  page: number;
  pageSize: number;
  total: number;
  isLoading: boolean;
  queryParams: Omit<FetchClipsParams, "page" | "page_size">;
  setPage: (nextPage: number) => void;
}): void {
  const { highlightId, items, page, pageSize, total, isLoading, queryParams, setPage } = options;
  const locatedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!highlightId) {
      locatedForRef.current = null;
      return;
    }
    if (isLoading || total <= items.length) {
      return;
    }
    if (items.some((item) => item.id === highlightId)) {
      locatedForRef.current = highlightId;
      return;
    }
    if (locatedForRef.current === highlightId) {
      return;
    }
    locatedForRef.current = highlightId;

    const controller = new AbortController();
    const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));

    void (async () => {
      for (let candidate = 1; candidate <= totalPages; candidate += 1) {
        if (candidate === page || controller.signal.aborted) {
          continue;
        }
        try {
          const res = await fetchClips(
            { ...queryParams, page: candidate, page_size: pageSize },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (res.items.some((item) => item.id === highlightId)) {
            setPage(candidate);
            return;
          }
        } catch {
          return;
        }
      }
    })();

    return () => controller.abort();
  }, [highlightId, isLoading, items, page, pageSize, queryParams, setPage, total]);
}

/** Scrolls the matching `[prefix]-[highlightId]` entry into view once per highlight key. */
export function useHighlightScroll(
  prefix: "project" | "clip",
  highlightId: string | null,
  readyDep: unknown,
): void {
  const lastScrolledRef = useRef<string | null>(null);

  useEffect(() => {
    if (!highlightId) {
      lastScrolledRef.current = null;
      return;
    }
    if (lastScrolledRef.current === highlightId) {
      return;
    }
    const target = document.getElementById(`${prefix}-${highlightId}`);
    if (!target) {
      return;
    }
    lastScrolledRef.current = highlightId;
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }, [prefix, highlightId, readyDep]);
}
