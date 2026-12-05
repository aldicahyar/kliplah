import { QueryClientContext, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { ClipCrossItem } from "../api/clips";
import { apiFetch } from "../api/client";
import type { ProjectSummary } from "../api/projects";
import {
  buildSearchGroups,
  fetchAllClipsForSearch,
  type SearchHit,
  type SearchRouteItem,
} from "../lib/search";

interface CorpusData {
  projects: ProjectSummary[];
  clips: ClipCrossItem[];
  /** One of the two lists failed to load; the other is still searchable (Minor). */
  partial: boolean;
}

/** Reopening search within this window reuses the corpus instead of reloading every clip page (Minor). */
const SEARCH_CORPUS_FRESH_MS = 30_000;

export interface SearchMorphProps {
  routes: readonly SearchRouteItem[];
  onNavigate: (to: string) => void;
  variant?: "rail" | "utility";
}

function SearchCorpusObserver({
  enabled,
  openSeq,
  onResolve,
}: {
  enabled: boolean;
  openSeq: number;
  onResolve: (state: { data?: CorpusData; isFetching: boolean; isError: boolean }) => void;
}) {
  const query = useQuery<CorpusData>({
    queryKey: ["search", "corpus"],
    enabled,
    staleTime: SEARCH_CORPUS_FRESH_MS,
    gcTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const [projects, clips] = await Promise.allSettled([
        apiFetch<ProjectSummary[]>("/api/projects", { signal }),
        fetchAllClipsForSearch(signal),
      ]);
      if (projects.status === "rejected" && clips.status === "rejected") {
        throw projects.reason;
      }
      return {
        projects: projects.status === "fulfilled" ? projects.value : [],
        clips: clips.status === "fulfilled" ? clips.value : [],
        partial: projects.status === "rejected" || clips.status === "rejected",
      };
    },
  });

  const refetchRef = useRef(query.refetch);
  refetchRef.current = query.refetch;
  const lastSeqRef = useRef(0);
  const dataUpdatedAtRef = useRef(query.dataUpdatedAt);
  dataUpdatedAtRef.current = query.dataUpdatedAt;

  useEffect(() => {
    if (enabled && openSeq > 0 && openSeq !== lastSeqRef.current) {
      lastSeqRef.current = openSeq;
      if (Date.now() - dataUpdatedAtRef.current >= SEARCH_CORPUS_FRESH_MS) {
        void refetchRef.current();
      }
    }
  }, [enabled, openSeq]);

  useEffect(() => {
    onResolve({
      data: query.data,
      isFetching: query.isFetching,
      isError: query.isError,
    });
  }, [onResolve, query.data, query.isError, query.isFetching]);

  return null;
}

function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.6" />
      <line x1="10.4" y1="10.4" x2="14" y2="14" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/**
 * Editorial sidebar Search Morph button expanding into client-side instant search
 * (`Ctrl+K` / `/` global shortcut) with grouped Project, Klip, and Halaman hits.
 */
export function SearchMorph({
  routes,
  onNavigate,
  variant = "rail",
}: SearchMorphProps) {
  const queryClient = useContext(QueryClientContext);
  const listboxId = `${useId()}-search-listbox`;
  const [isOpen, setIsOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [openSeq, setOpenSeq] = useState(0);
  const [queryText, setQueryText] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  // Typing stays responsive on a large corpus: results follow the text at lower priority (Minor).
  const deferredQuery = useDeferredValue(queryText);
  const [corpusState, setCorpusState] = useState<{
    data?: CorpusData;
    isFetching: boolean;
    isError: boolean;
  }>({ isFetching: false, isError: false });

  const rootRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const hitRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const openSearch = useCallback(() => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("kliplah:close-dropdowns"));
    }
    if (!isOpen) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    setHasOpened(true);
    setOpenSeq((seq) => seq + 1);
    setIsOpen(true);
    setActiveIndex(0);
  }, [isOpen]);

  const closeSearch = useCallback((restoreFocus = true) => {
    setIsOpen(false);
    setQueryText("");
    setActiveIndex(0);
    if (restoreFocus) {
      const target = previousFocusRef.current;
      if (target && target.isConnected && !target.closest("[hidden]")) {
        target.focus();
      } else {
        window.requestAnimationFrame(() => {
          triggerRef.current?.focus();
        });
      }
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        !rootRef.current?.contains(target) &&
        !dialogRef.current?.contains(target)
      ) {
        closeSearch(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [closeSearch, isOpen]);

  useEffect(() => {
    const handleGlobalKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (isOpen) {
          closeSearch(true);
        } else {
          openSearch();
        }
        return;
      }

      if (event.key === "Escape" && isOpen) {
        event.preventDefault();
        closeSearch(true);
        return;
      }

      if (
        event.key === "/" &&
        !isOpen &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target?.isContentEditable
        ) {
          return;
        }
        event.preventDefault();
        openSearch();
      }
    };

    document.addEventListener("keydown", handleGlobalKey);
    return () => document.removeEventListener("keydown", handleGlobalKey);
  }, [closeSearch, isOpen, openSearch]);

  const groups = useMemo(
    () =>
      buildSearchGroups(deferredQuery, {
        routes,
        projects: corpusState.data?.projects ?? [],
        clips: corpusState.data?.clips ?? [],
      }),
    [corpusState.data?.clips, corpusState.data?.projects, deferredQuery, routes],
  );

  const flatHits = useMemo<SearchHit[]>(
    () => [...groups.projects, ...groups.clips, ...groups.pages],
    [groups.clips, groups.pages, groups.projects],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [queryText]);

  useEffect(() => {
    if (!isOpen) return;
    const hitEl = hitRefs.current[activeIndex];
    if (hitEl && typeof hitEl.scrollIntoView === "function") {
      hitEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, isOpen]);

  const handleSelectHit = (hit: SearchHit) => {
    closeSearch(false);
    onNavigate(hit.to);
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch(true);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatHits.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatHits.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatHits.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatHits.length) % flatHits.length);
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = flatHits[activeIndex] ?? flatHits[0];
      if (target) {
        handleSelectHit(target);
      }
    }
  };

  const hitOffsetMap = useMemo(() => {
    const map = new Map<string, number>();
    flatHits.forEach((hit, index) => map.set(hit.key, index));
    return map;
  }, [flatHits]);

  const showInitialLoading = corpusState.isFetching && !corpusState.data;
  const renderedGroups: Array<{ label: string; items: SearchHit[] }> = [
    { label: "Project", items: groups.projects },
    { label: "Klip", items: groups.clips },
    { label: "Halaman", items: groups.pages },
  ];

  const activeOptionId =
    isOpen && flatHits[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined;

  const modalContent =
    isOpen && typeof document !== "undefined"
      ? createPortal(
          <div
            className="search-modal-backdrop"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                closeSearch(false);
              }
            }}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label="Pencarian cepat"
              className="search-modal-dialog"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  closeSearch(true);
                }
              }}
            >
              <div className="search-morph-input-row">
                <SearchIcon />
                <input
                  ref={inputRef}
                  type="search"
                  role="combobox"
                  aria-expanded={isOpen}
                  aria-controls={listboxId}
                  aria-activedescendant={activeOptionId}
                  aria-autocomplete="list"
                  className="search-morph-input"
                  aria-label="Cari project, klip, atau halaman"
                  placeholder="Cari project, klip, menu..."
                  value={queryText}
                  onChange={(event) => setQueryText(event.target.value)}
                  onKeyDown={handleInputKeyDown}
                />
                <button
                  type="button"
                  className="search-close-btn caps"
                  aria-label="Esc, tutup pencarian"
                  onClick={() => closeSearch(true)}
                >
                  Esc
                </button>
              </div>

              <div
                id={listboxId}
                role="listbox"
                className="search-results-panel"
                aria-label="Hasil pencarian"
              >
                {showInitialLoading ? (
                  <p className="search-results-status">Memuat daftar project dan klip...</p>
                ) : corpusState.isError && !corpusState.data ? (
                  <p className="search-results-status">
                    Daftar project dan klip gagal dimuat; menampilkan menu.
                  </p>
                ) : corpusState.data?.partial ? (
                  <p className="search-results-status">
                    Sebagian data gagal dimuat; hasil mungkin belum lengkap.
                  </p>
                ) : null}

                {!showInitialLoading && flatHits.length === 0 ? (
                  <p className="search-results-status">Tidak ada hasil cocok.</p>
                ) : (
                  renderedGroups.map((group) => {
                    if (group.items.length === 0) return null;
                    return (
                      <div key={group.label} className="search-group">
                        <div className="search-group-label caps">{group.label}</div>
                        {group.items.map((hit) => {
                          const idx = hitOffsetMap.get(hit.key) ?? 0;
                          const isActive = idx === activeIndex;
                          return (
                            <button
                              key={hit.key}
                              id={`${listboxId}-opt-${idx}`}
                              role="option"
                              aria-selected={isActive}
                              ref={(el) => {
                                hitRefs.current[idx] = el;
                              }}
                              type="button"
                              className={`search-hit-item${isActive ? " is-active" : ""}`}
                              onMouseEnter={() => setActiveIndex(idx)}
                              onClick={() => handleSelectHit(hit)}
                            >
                              <span className="search-hit-title">{hit.title}</span>
                              {hit.meta ? (
                                <span className="search-hit-meta">{hit.meta}</span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div
      ref={rootRef}
      className={`search-morph search-morph--${variant}${isOpen ? " is-open" : ""}`}
    >
      {queryClient ? (
        <SearchCorpusObserver
          enabled={hasOpened}
          openSeq={openSeq}
          onResolve={setCorpusState}
        />
      ) : null}

      <button
        ref={triggerRef}
        type="button"
        className="search-morph-btn"
        aria-label="Cari project, klip, dan halaman (Ctrl+K atau /)"
        aria-expanded={isOpen}
        onClick={openSearch}
      >
        <span className="search-morph-btn-left">
          <SearchIcon />
          <span className="caps">Cari</span>
        </span>
        <span className="search-shortcut-cue caps" aria-hidden="true">
          /
        </span>
      </button>

      {modalContent}
    </div>
  );
}
