import { useCallback, useEffect, useMemo, useRef } from "react";
import { LAYOUT_LABELS } from "../../lib/layoutEdit";
import { formatClock } from "../../lib/subtitleEdit";
import type { DocContext, EditDoc } from "../doc";
import type { Selection } from "../selection";
import {
  clampZoom,
  fitPxPerSec,
  MAX_PX_PER_SEC,
  pxToSec,
  rulerTicks,
  type TimelineView,
} from "../timelineMath";

export type LaneId = "teks" | "subtitel" | "bingkai" | "video" | "logo";
export type TimelineMode = "sederhana" | "lengkap";

export const TIMELINE_MODE_KEY = "kliplah:editor-timeline-mode";

export function readTimelineMode(): TimelineMode {
  try {
    return localStorage.getItem(TIMELINE_MODE_KEY) === "sederhana"
      ? "sederhana"
      : "lengkap";
  } catch {
    return "lengkap";
  }
}

export interface EditorTimelineProps {
  doc: EditDoc;
  ctx: DocContext;
  view: TimelineView;
  onView: (next: TimelineView) => void;
  playerTime: number;
  playing?: boolean;
  seek: (t: number) => void;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  mode: TimelineMode;
  onMode: (mode: TimelineMode) => void;
}

interface TimelineBlock {
  lane: LaneId;
  kind: string;
  id: string;
  start: number;
  end: number;
  label: string;
  accessibleName: string;
  selection: Selection;
}

const LANE_LABELS: Record<LaneId, string> = {
  teks: "Teks",
  subtitel: "Subtitel",
  bingkai: "Bingkai",
  video: "Video",
  logo: "Logo",
};

function isSelectionMatch(a: Selection, b: Selection): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "overlay" && b.kind === "overlay") return a.id === b.id;
  if (a.kind === "line" && b.kind === "line") return a.id === b.id;
  if (a.kind === "part" && b.kind === "part") return a.index === b.index;
  return true;
}

export function EditorTimeline({
  doc,
  ctx,
  view,
  onView,
  playerTime,
  playing = false,
  seek,
  selection,
  onSelect,
  mode,
  onMode,
}: EditorTimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const rulerDragRef = useRef(false);
  const playheadDragRef = useRef(false);
  const viewRef = useRef(view);
  viewRef.current = view;

  const duration = Math.max(0.1, ctx.duration);
  const minZoom = fitPxPerSec(duration, view.width);
  const totalWidth = Math.max(view.width, duration * view.pxPerSec);
  const ticks = useMemo(() => rulerTicks(view, duration), [view, duration]);

  const setZoom = useCallback(
    (nextPxPerSec: number) => {
      const cur = viewRef.current;
      const clamped = clampZoom(nextPxPerSec, duration, cur.width);
      onView({ ...cur, pxPerSec: clamped });
    },
    [duration, onView],
  );

  // Measure timeline scroll container width and clamp zoom on resize (Penting 6)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateWidth = (rawWidth: number) => {
      const w = Math.round(rawWidth);
      if (w <= 0) return;
      const cur = viewRef.current;
      const clampedZoom = clampZoom(cur.pxPerSec, duration, w);
      if (w !== cur.width || clampedZoom !== cur.pxPerSec) {
        onView({ ...cur, width: w, pxPerSec: clampedZoom });
      }
    };

    if (el.clientWidth > 0) {
      updateWidth(el.clientWidth);
    }

    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [duration, onView]);

  // Native non-passive wheel listener so Ctrl+wheel does not zoom the page (Minor 4)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.85;
      setZoom(viewRef.current.pxPerSec * factor);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setZoom]);

  // Follow playhead horizontally while playing
  useEffect(() => {
    const el = scrollRef.current;
    if (!playing || !el) return;
    const playheadX = playerTime * view.pxPerSec;
    if (playheadX < el.scrollLeft || playheadX > el.scrollLeft + el.clientWidth - 40) {
      const nextLeft = Math.max(0, playheadX - el.clientWidth * 0.25);
      el.scrollLeft = nextLeft;
      onView({ ...view, scrollLeft: nextLeft });
    }
  }, [playing, playerTime, view, onView]);

  const visibleLanes: LaneId[] =
    mode === "sederhana"
      ? ["teks", "subtitel"]
      : ["teks", "subtitel", "bingkai", "video", "logo"];

  const blocksByLane = useMemo(() => {
    const map: Record<LaneId, TimelineBlock[]> = {
      teks: [],
      subtitel: [],
      bingkai: [],
      video: [],
      logo: [],
    };

    const hookCfg = doc.style.hook as Record<string, unknown> | undefined;
    if (hookCfg?.enabled !== false && doc.hook_text.trim()) {
      const hookDur =
        hookCfg?.duration === "full"
          ? duration
          : typeof hookCfg?.duration === "number"
            ? Math.min(duration, Math.max(0.2, hookCfg.duration))
            : Math.min(duration, 3);
      map.teks.push({
        lane: "teks",
        kind: "hook",
        id: "hook",
        start: 0,
        end: hookDur,
        label: doc.hook_text,
        accessibleName: `Hook: ${doc.hook_text}, ${formatClock(0)} sampai ${formatClock(hookDur)}`,
        selection: { kind: "hook" },
      });
    }

    for (const o of doc.overlays) {
      const kindLabel = o.type === "label" ? "Label" : o.type === "arrow" ? "Panah" : "Emoji";
      const txt = o.type === "label" ? (o.text ?? "Label") : kindLabel;
      map.teks.push({
        lane: "teks",
        kind: "overlay",
        id: o.id,
        start: o.start,
        end: o.end,
        label: txt,
        accessibleName: `${kindLabel}: ${txt}, ${formatClock(o.start)} sampai ${formatClock(o.end)}`,
        selection: { kind: "overlay", id: o.id },
      });
    }

    for (const line of doc.subtitles) {
      map.subtitel.push({
        lane: "subtitel",
        kind: "line",
        id: String(line.id),
        start: line.start,
        end: line.end,
        label: line.text,
        accessibleName: `Subtitel: ${line.text}, ${formatClock(line.start)} sampai ${formatClock(line.end)}`,
        selection: { kind: "line", id: line.id },
      });
    }

    doc.layout_segments.forEach((seg, index) => {
      const name = LAYOUT_LABELS[seg.layout] ?? seg.layout;
      map.bingkai.push({
        lane: "bingkai",
        kind: "part",
        id: String(index),
        start: seg.start,
        end: seg.end,
        label: name,
        accessibleName: `Bingkai: ${name}, ${formatClock(seg.start)} sampai ${formatClock(seg.end)}`,
        selection: { kind: "part", index },
      });
    });

    let acc = 0;
    doc.pieces.forEach((piece, index) => {
      const span = Math.max(0, piece.end - piece.start);
      const start = acc;
      const end = acc + span;
      acc = end;
      map.video.push({
        lane: "video",
        kind: "piece",
        id: String(index),
        start,
        end,
        label: `Potongan ${index + 1}`,
        accessibleName: `Video: Potongan ${index + 1}, ${formatClock(start)} sampai ${formatClock(end)}`,
        selection: { kind: "video" },
      });
    });

    const rawLogo = doc.style.logo as Record<string, unknown> | null | undefined;
    if (rawLogo && typeof rawLogo === "object" && rawLogo.enabled !== false && rawLogo.asset_id) {
      map.logo.push({
        lane: "logo",
        kind: "logo",
        id: "logo",
        start: 0,
        end: duration,
        label: "Logo",
        accessibleName: `Logo, ${formatClock(0)} sampai ${formatClock(duration)}`,
        selection: { kind: "logo" },
      });
    }

    return map;
  }, [doc, duration]);

  const seekFromPointer = (clientX: number, target: HTMLElement) => {
    if (!Number.isFinite(clientX)) return;
    const rect = target.getBoundingClientRect();
    const x = clientX - rect.left;
    const t = Math.max(0, Math.min(duration, pxToSec(x, { ...view, scrollLeft: 0 })));
    seek(t);
  };

  const handleModeChange = (nextMode: TimelineMode) => {
    try {
      localStorage.setItem(TIMELINE_MODE_KEY, nextMode);
    } catch {
      // ignore storage errors
    }
    onMode(nextMode);
  };

  const handleBlockKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const row = e.currentTarget.closest(".editor-timeline-track");
    if (!row) return;
    const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>("[data-kind]"));
    const idx = buttons.indexOf(e.currentTarget);
    if (idx === -1) return;
    const nextIdx = e.key === "ArrowRight" ? idx + 1 : idx - 1;
    if (nextIdx >= 0 && nextIdx < buttons.length) {
      e.preventDefault();
      e.stopPropagation();
      buttons[nextIdx].focus();
    }
  };

  return (
    <div className="editor-timeline-inner">
      <div className="editor-timeline-toolbar">
        <div className="editor-timeline-mode">
          <button
            type="button"
            className={`editor-btn${mode === "sederhana" ? " is-active" : ""}`}
            aria-pressed={mode === "sederhana"}
            onClick={() => handleModeChange("sederhana")}
          >
            Sederhana
          </button>
          <button
            type="button"
            className={`editor-btn${mode === "lengkap" ? " is-active" : ""}`}
            aria-pressed={mode === "lengkap"}
            onClick={() => handleModeChange("lengkap")}
          >
            Lengkap
          </button>
        </div>

        <div className="editor-timeline-zoom">
          <button
            type="button"
            className="editor-btn"
            aria-label="Perkecil zoom"
            onClick={() => setZoom(view.pxPerSec * 0.8)}
          >
            -
          </button>
          <input
            type="range"
            aria-label="Zoom lajur waktu"
            min={minZoom}
            max={MAX_PX_PER_SEC}
            step={1}
            value={view.pxPerSec}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
          <button
            type="button"
            className="editor-btn"
            aria-label="Perbesar zoom"
            onClick={() => setZoom(view.pxPerSec * 1.25)}
          >
            +
          </button>
        </div>
      </div>

      <div className="editor-timeline-body">
        <div className="editor-timeline-headers" aria-hidden="true">
          <div className="editor-timeline-ruler-spacer" />
          {visibleLanes.map((lane) => (
            <div key={lane} className="editor-timeline-lane-label">
              {LANE_LABELS[lane]}
            </div>
          ))}
        </div>

        <div
          ref={scrollRef}
          className="editor-timeline-scroll"
          onScroll={(e) =>
            onView({ ...view, scrollLeft: e.currentTarget.scrollLeft })
          }
        >
          <div
            className="editor-timeline-canvas"
            style={{ width: `${totalWidth}px` }}
          >
            <div
              ref={rulerRef}
              className="editor-timeline-ruler"
              onPointerDown={(e) => {
                rulerDragRef.current = true;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                seekFromPointer(e.clientX, e.currentTarget);
              }}
              onPointerMove={(e) => {
                if (!rulerDragRef.current) return;
                seekFromPointer(e.clientX, e.currentTarget);
              }}
              onPointerUp={() => {
                rulerDragRef.current = false;
              }}
              onPointerCancel={() => {
                rulerDragRef.current = false;
              }}
            >
              {ticks.map((tick) => (
                <div
                  key={tick.t}
                  className={`editor-timeline-tick${tick.major ? " is-major" : ""}`}
                  style={{ left: `${tick.t * view.pxPerSec}px` }}
                >
                  {tick.major ? (
                    <span className="editor-timeline-tick-label tabular">{tick.label}</span>
                  ) : null}
                </div>
              ))}
            </div>

            <div
              className="editor-timeline-lanes"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  onSelect(null);
                }
              }}
            >
              {visibleLanes.map((lane) => {
                const blocks = blocksByLane[lane];
                return (
                  <div
                    key={lane}
                    className="editor-timeline-track"
                    data-lane={lane}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) {
                        onSelect(null);
                      }
                    }}
                  >
                    {blocks.map((blk) => {
                      const left = blk.start * view.pxPerSec;
                      const width = Math.max(12, (blk.end - blk.start) * view.pxPerSec);
                      const selected = isSelectionMatch(selection, blk.selection);
                      return (
                        <button
                          key={`${blk.kind}-${blk.id}`}
                          type="button"
                          className={`editor-timeline-block${selected ? " is-selected" : ""}`}
                          style={{ left: `${left}px`, width: `${width}px` }}
                          data-lane={blk.lane}
                          data-kind={blk.kind}
                          data-id={blk.id}
                          aria-label={blk.accessibleName}
                          aria-pressed={selected}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelect(blk.selection);
                          }}
                          onKeyDown={handleBlockKeyDown}
                        >
                          <span className="editor-timeline-block-text">{blk.label}</span>
                        </button>
                      );
                    })}

                    {lane === "video"
                      ? ctx.boundaries.map((b) => (
                          <div
                            key={`seam-${b}`}
                            className="editor-timeline-seam"
                            style={{ left: `${b * view.pxPerSec}px` }}
                            aria-hidden="true"
                          />
                        ))
                      : null}
                  </div>
                );
              })}

              <div
                className="editor-timeline-playhead"
                style={{ left: `${playerTime * view.pxPerSec}px` }}
                aria-hidden="true"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  playheadDragRef.current = true;
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  if (rulerRef.current) {
                    seekFromPointer(e.clientX, rulerRef.current);
                  }
                }}
                onPointerMove={(e) => {
                  if (!playheadDragRef.current || !rulerRef.current) return;
                  seekFromPointer(e.clientX, rulerRef.current);
                }}
                onPointerUp={() => {
                  playheadDragRef.current = false;
                }}
                onPointerCancel={() => {
                  playheadDragRef.current = false;
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
