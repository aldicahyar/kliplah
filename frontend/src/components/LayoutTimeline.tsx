import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipPatch, ClipWithStyleOut } from "../api/clips";
import { useProjectDetail } from "../api/projects";
import { normalizeClipPieces } from "../lib/clipPreview";
import {
  availableLayouts,
  BOUNDARY_NUDGE_SEC,
  canMergeWithNext,
  canSplitAt,
  LAYOUT_LABELS,
  LAYOUT_PARAM_RANGES,
  mergeSegmentWithNext,
  moveBoundary,
  parseLayoutSegments,
  pieceBoundaries,
  setSegmentLayout,
  setSegmentParam,
  splitSegmentAt,
  type EditableLayout,
  type LayoutSegment,
} from "../lib/layoutEdit";
import { EditorialDropdown } from "./EditorialDropdown";

export interface LayoutTimelineProps {
  clip: ClipWithStyleOut;
  locked: boolean;
  enqueue: (
    build: (latest: ClipWithStyleOut) => ClipPatch | null,
    opts?: { kind?: "trim" | "other" },
  ) => Promise<ClipWithStyleOut | null>;
  playerTime: number;
  playerPlaying?: boolean;
  seek: (t: number) => void;
  hasFacecam?: boolean;
  onDraftLayout?: (segments: unknown[] | null) => void;
  registerFlush?: (flush: (() => void) | null) => void;
}

interface PendingParam {
  index: number;
  key: string;
  value: unknown;
}

const DEBOUNCE_MS = 400;

function formatClockShort(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function paramNum(seg: LayoutSegment, key: string, fallback: number): number {
  const v = seg.params?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function paramColor(seg: LayoutSegment): string {
  const v = seg.params?.color;
  return typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v) ? v : "#000000";
}

export function LayoutTimeline({
  clip,
  locked,
  enqueue,
  playerTime,
  seek,
  hasFacecam: hasFacecamProp,
  onDraftLayout,
  registerFlush,
}: LayoutTimelineProps) {
  const projectQuery = useProjectDetail(
    hasFacecamProp === undefined ? (clip.project_id ?? undefined) : undefined,
  );
  const hasFacecam =
    hasFacecamProp ?? Boolean(projectQuery.data?.project?.facecam_box);

  const serverSegments = useMemo(
    () => parseLayoutSegments(clip.layout_segments ?? []),
    [clip.layout_segments],
  );
  const pieces = useMemo(
    () => normalizeClipPieces(clip.pieces, clip.project_id ?? ""),
    [clip.pieces, clip.project_id],
  );
  const boundaries = useMemo(() => pieceBoundaries(pieces), [pieces]);

  const totalDuration = useMemo(() => {
    if (serverSegments.length > 0) {
      return Math.max(0.1, serverSegments[serverSegments.length - 1].end);
    }
    const sum = pieces.reduce((acc, p) => acc + Math.max(0, p.end - p.start), 0);
    return Math.max(0.1, sum);
  }, [serverSegments, pieces]);

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [pendingParams, setPendingParams] = useState<Record<string, PendingParam>>({});
  const unsentRef = useRef<Map<string, PendingParam>>(new Map());
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (selectedIndex >= serverSegments.length && serverSegments.length > 0) {
      setSelectedIndex(serverSegments.length - 1);
    }
  }, [selectedIndex, serverSegments.length]);

  const displaySegments = useMemo(() => {
    const entries = Object.values(pendingParams);
    if (entries.length === 0) return serverSegments;
    const next = serverSegments.map((seg) => ({
      ...seg,
      params: { ...seg.params },
    }));
    for (const item of entries) {
      if (item.index >= 0 && item.index < next.length) {
        next[item.index] = setSegmentParam(next[item.index], item.key, item.value);
      }
    }
    return next;
  }, [serverSegments, pendingParams]);

  const hasDraft = Object.keys(pendingParams).length > 0;
  useEffect(() => {
    onDraftLayout?.(hasDraft ? displaySegments : null);
  }, [hasDraft, displaySegments, onDraftLayout]);

  useEffect(() => {
    return () => {
      onDraftLayout?.(null);
    };
  }, [onDraftLayout]);

  const flushPending = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (unsentRef.current.size === 0) return;
    const batch = Array.from(unsentRef.current.entries());
    unsentRef.current.clear();

    void enqueue((latest) => {
      const base = parseLayoutSegments(latest.layout_segments ?? []);
      let changed = false;
      const next = base.map((seg) => ({ ...seg, params: { ...seg.params } }));
      for (const [, item] of batch) {
        if (item.index >= 0 && item.index < next.length) {
          const seg = next[item.index];
          const isKnown =
            item.key in LAYOUT_PARAM_RANGES[seg.layout] ||
            (seg.layout === "fit_solid" && item.key === "color");
          if (!isKnown) continue;
          next[item.index] = setSegmentParam(seg, item.key, item.value);
          changed = true;
        }
      }
      return changed ? { layout_segments: next } : null;
    }).then((updated) => {
      setPendingParams((prev) => {
        const next = { ...prev };
        for (const [k, sent] of batch) {
          const cur = next[k];
          if (!cur) continue;
          if (!updated || Object.is(cur.value, sent.value)) {
            delete next[k];
          }
        }
        return next;
      });
    });
  }, [enqueue]);

  const flushRef = useRef(flushPending);
  flushRef.current = flushPending;

  useEffect(() => {
    registerFlush?.(() => flushRef.current());
    return () => {
      registerFlush?.(null);
      flushRef.current();
    };
  }, [registerFlush]);

  const scheduleParamChange = (index: number, key: string, value: unknown) => {
    const mapKey = `${index}:${key}`;
    const item: PendingParam = { index, key, value };
    setPendingParams((prev) => ({ ...prev, [mapKey]: item }));
    unsentRef.current.set(mapKey, item);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flushRef.current();
    }, DEBOUNCE_MS);
  };

  const applyImmediate = (
    transform: (segs: LayoutSegment[]) => LayoutSegment[] | null,
    nextSelected?: number,
  ) => {
    if (locked) return;
    flushRef.current();
    void enqueue((latest) => {
      const segs = parseLayoutSegments(latest.layout_segments ?? []);
      const next = transform(segs);
      return next ? { layout_segments: next } : null;
    }).then((updated) => {
      if (updated && typeof nextSelected === "number") {
        setSelectedIndex(nextSelected);
      }
    });
  };

  const safeIndex = clamp(selectedIndex, 0, Math.max(0, displaySegments.length - 1));
  const selectedSeg = displaySegments[safeIndex] ?? null;
  const canSplit = !locked && canSplitAt(displaySegments, playerTime, boundaries);
  const canMerge = !locked && canMergeWithNext(displaySegments, safeIndex);
  const canMoveBack =
    canMerge &&
    selectedSeg !== null &&
    moveBoundary(displaySegments, safeIndex, selectedSeg.end - BOUNDARY_NUDGE_SEC, boundaries) !==
      displaySegments;
  const canMoveForward =
    canMerge &&
    selectedSeg !== null &&
    moveBoundary(displaySegments, safeIndex, selectedSeg.end + BOUNDARY_NUDGE_SEC, boundaries) !==
      displaySegments;
  const canBoundaryHere =
    canMerge &&
    selectedSeg !== null &&
    Math.abs(playerTime - selectedSeg.end) >= 0.01 &&
    moveBoundary(displaySegments, safeIndex, playerTime, boundaries) !== displaySegments;

  const layoutOptions = useMemo(() => {
    const base: Array<{ value: string; label: string; disabled?: boolean }> = availableLayouts(
      hasFacecam,
    ).map((l) => ({
      value: l,
      label: LAYOUT_LABELS[l],
    }));
    if (selectedSeg && !base.some((o) => o.value === selectedSeg.layout)) {
      base.unshift({
        value: selectedSeg.layout,
        label: LAYOUT_LABELS[selectedSeg.layout] ?? selectedSeg.layout,
        disabled: true,
      });
    }
    return base;
  }, [hasFacecam, selectedSeg]);

  const playheadPct = clamp((playerTime / totalDuration) * 100, 0, 100);

  return (
    <div className="layout-timeline">
      <div className="layout-timeline-track-wrap">
        <div className="layout-timeline-track" role="group" aria-label="Lajur waktu bingkai">
          {displaySegments.map((seg, i) => {
            const widthPct = ((seg.end - seg.start) / totalDuration) * 100;
            const isSelected = i === safeIndex;
            return (
              <button
                key={`${seg.piece_index}-${i}-${seg.start}`}
                type="button"
                aria-pressed={isSelected}
                aria-label={`Bagian ${i + 1}: ${LAYOUT_LABELS[seg.layout]}, ${formatClockShort(seg.start)}–${formatClockShort(seg.end)}`}
                className={`layout-timeline-block${isSelected ? " is-selected" : ""}`}
                style={{ width: `${Math.max(4, widthPct)}%` }}
                onClick={() => {
                  setSelectedIndex(i);
                  seek(seg.start);
                }}
              >
                <span className="layout-timeline-block-label">{LAYOUT_LABELS[seg.layout]}</span>
              </button>
            );
          })}
          {boundaries.map((b) => (
            <span
              key={`piece-${b}`}
              className="layout-timeline-piece-boundary"
              style={{ left: `${clamp((b / totalDuration) * 100, 0, 100)}%` }}
              aria-hidden="true"
            />
          ))}
          <span
            className="layout-timeline-playhead"
            style={{ left: `${playheadPct}%` }}
            aria-hidden="true"
          />
        </div>
        <div className="layout-timeline-ticks" aria-hidden="true">
          <span>0:00</span>
          <span>{formatClockShort(totalDuration)}</span>
        </div>
      </div>

      <div className="layout-timeline-actions">
        <button
          type="button"
          className="btn-quiet"
          disabled={!canSplit}
          onClick={() =>
            applyImmediate((segs) => {
              if (!canSplitAt(segs, playerTime, boundaries)) return null;
              return splitSegmentAt(segs, playerTime);
            })
          }
        >
          Potong di sini
        </button>
        <button
          type="button"
          className="btn-quiet"
          disabled={!canMerge}
          onClick={() =>
            applyImmediate((segs) => {
              if (!canMergeWithNext(segs, safeIndex)) return null;
              return mergeSegmentWithNext(segs, safeIndex);
            })
          }
        >
          Gabung dengan berikutnya
        </button>
      </div>

      {selectedSeg ? (
        <div className="layout-timeline-detail">
          <div className="layout-timeline-detail-head">
            <span className="caps">
              {`Bagian ${safeIndex + 1} dari ${displaySegments.length} · ${formatClockShort(selectedSeg.start)}–${formatClockShort(selectedSeg.end)}`}
            </span>
          </div>

          {canMerge ? (
            <div className="layout-timeline-boundary-row">
              <span className="style-label">Batas akhir</span>
              <div className="subtitle-time-group">
                <button
                  type="button"
                  className="btn-quiet subtitle-nudge-btn"
                  aria-label="Geser batas mundur 0,5 detik"
                  disabled={!canMoveBack}
                  onClick={() =>
                    applyImmediate((segs) => {
                      const target = segs[safeIndex];
                      if (!target) return null;
                      const next = moveBoundary(
                        segs,
                        safeIndex,
                        target.end - BOUNDARY_NUDGE_SEC,
                        boundaries,
                      );
                      return next === segs ? null : next;
                    })
                  }
                >
                  -
                </button>
                <span className="mono subtitle-clock">{formatClockShort(selectedSeg.end)}</span>
                <button
                  type="button"
                  className="btn-quiet subtitle-nudge-btn"
                  aria-label="Geser batas maju 0,5 detik"
                  disabled={!canMoveForward}
                  onClick={() =>
                    applyImmediate((segs) => {
                      const target = segs[safeIndex];
                      if (!target) return null;
                      const next = moveBoundary(
                        segs,
                        safeIndex,
                        target.end + BOUNDARY_NUDGE_SEC,
                        boundaries,
                      );
                      return next === segs ? null : next;
                    })
                  }
                >
                  +
                </button>
                <button
                  type="button"
                  className="link-act is-sub"
                  disabled={!canBoundaryHere}
                  onClick={() =>
                    applyImmediate((segs) => {
                      const next = moveBoundary(segs, safeIndex, playerTime, boundaries);
                      return next === segs ? null : next;
                    })
                  }
                >
                  Batas di sini
                </button>
              </div>
            </div>
          ) : null}

          <div className="style-field">
            <span className="style-label">Tata letak</span>
            {selectedSeg.layout === "stack" ? (
              <p className="key-footnote">{LAYOUT_LABELS.stack}</p>
            ) : null}
            <EditorialDropdown
              ariaLabel="Tata letak bagian"
              value={selectedSeg.layout}
              options={layoutOptions}
              disabled={locked}
              onChange={(val) =>
                applyImmediate((segs) => {
                  const target = segs[safeIndex];
                  if (!target) return null;
                  const updated = setSegmentLayout(target, val as EditableLayout);
                  return segs.map((s, idx) => (idx === safeIndex ? updated : s));
                })
              }
            />
          </div>

          <LayoutParamControls
            segment={selectedSeg}
            segmentIndex={safeIndex}
            locked={locked}
            onParamChange={scheduleParamChange}
          />
        </div>
      ) : null}
    </div>
  );
}

interface LayoutParamControlsProps {
  segment: LayoutSegment;
  segmentIndex: number;
  locked: boolean;
  onParamChange: (index: number, key: string, value: unknown) => void;
}

function LayoutParamControls({
  segment,
  segmentIndex,
  locked,
  onParamChange,
}: LayoutParamControlsProps) {
  const ranges = LAYOUT_PARAM_RANGES[segment.layout];

  if (segment.layout === "face_crop" || segment.layout === "gameplay_full") {
    const xVal = paramNum(segment, "x", ranges.x.default);
    const zoomVal = paramNum(segment, "zoom", ranges.zoom.default);
    return (
      <div className="style-field-grid">
        <label className="style-field">
          <span className="style-label">{`Posisi horizontal (${Math.round(xVal * 100)}%)`}</span>
          <input
            type="range"
            min={ranges.x.min}
            max={ranges.x.max}
            step={0.01}
            value={xVal}
            disabled={locked}
            onChange={(e) => onParamChange(segmentIndex, "x", Number(e.target.value))}
          />
        </label>
        <label className="style-field">
          <span className="style-label">{`Perbesaran (${zoomVal.toFixed(2)}x)`}</span>
          <input
            type="range"
            aria-label="Perbesaran"
            min={ranges.zoom.min}
            max={ranges.zoom.max}
            step={0.05}
            value={zoomVal}
            disabled={locked}
            onChange={(e) => onParamChange(segmentIndex, "zoom", Number(e.target.value))}
          />
        </label>
      </div>
    );
  }

  if (segment.layout === "fit_blur" || segment.layout === "fit_solid") {
    const yVal = paramNum(segment, "y", ranges.y.default);
    const scaleVal = paramNum(segment, "scale", ranges.scale.default);
    return (
      <div className="style-field-grid">
        <label className="style-field">
          <span className="style-label">{`Posisi vertikal (${Math.round(yVal * 100)}%)`}</span>
          <input
            type="range"
            aria-label="Posisi vertikal"
            min={ranges.y.min}
            max={ranges.y.max}
            step={0.01}
            value={yVal}
            disabled={locked}
            onChange={(e) => onParamChange(segmentIndex, "y", Number(e.target.value))}
          />
        </label>
        <label className="style-field">
          <span className="style-label">{`Skala (${Math.round(scaleVal * 100)}%)`}</span>
          <input
            type="range"
            aria-label="Skala"
            min={ranges.scale.min}
            max={ranges.scale.max}
            step={0.01}
            value={scaleVal}
            disabled={locked}
            onChange={(e) => onParamChange(segmentIndex, "scale", Number(e.target.value))}
          />
        </label>
        {segment.layout === "fit_solid" ? (
          <label className="style-field">
            <span className="style-label">Warna latar</span>
            <input
              type="color"
              className="style-color-input"
              aria-label="Warna latar"
              value={paramColor(segment)}
              disabled={locked}
              onChange={(e) => onParamChange(segmentIndex, "color", e.target.value)}
            />
          </label>
        ) : null}
      </div>
    );
  }

  if (segment.layout === "facecam_gameplay") {
    const splitVal = paramNum(segment, "split", ranges.split.default);
    const gameXVal = paramNum(segment, "game_x", ranges.game_x.default);
    return (
      <div className="style-field-grid">
        <label className="style-field">
          <span className="style-label">{`Pembagian (${Math.round(splitVal * 100)}%)`}</span>
          <input
            type="range"
            aria-label="Pembagian"
            min={ranges.split.min}
            max={ranges.split.max}
            step={0.01}
            value={splitVal}
            disabled={locked}
            onChange={(e) => onParamChange(segmentIndex, "split", Number(e.target.value))}
          />
        </label>
        <label className="style-field">
          <span className="style-label">{`Posisi permainan (${Math.round(gameXVal * 100)}%)`}</span>
          <input
            type="range"
            aria-label="Posisi permainan"
            min={ranges.game_x.min}
            max={ranges.game_x.max}
            step={0.01}
            value={gameXVal}
            disabled={locked}
            onChange={(e) => onParamChange(segmentIndex, "game_x", Number(e.target.value))}
          />
        </label>
      </div>
    );
  }

  return null;
}
