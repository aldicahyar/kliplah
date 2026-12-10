import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipPatch, ClipWithStyleOut } from "../api/clips";
import { normalizeClipPieces } from "../lib/clipPreview";
import {
  newLabel,
  OVERLAY_NUDGE_SEC,
  parseOverlays,
  removeOverlay,
  restoreOverlay,
  updateOverlay,
  type Overlay,
  type OverlayStyle,
} from "../lib/overlayEdit";
import { formatClock } from "../lib/subtitleEdit";
import { StatusNotice } from "./StatusNotice";
import { UndoBar } from "./UndoBar";

export interface OverlayEditorProps {
  clip: ClipWithStyleOut;
  locked: boolean;
  enqueue: (
    build: (latest: ClipWithStyleOut) => ClipPatch | null,
    opts?: { kind?: "trim" | "other" },
  ) => Promise<ClipWithStyleOut | null>;
  playerTime: number;
  seek: (t: number) => void;
  selectedId?: string | null;
  onSelectId?: (id: string | null) => void;
  onDraftOverlays?: (overlays: Overlay[] | null) => void;
  registerFlush?: (flush: (() => void) | null) => void;
  registerMove?: (
    fn:
      | ((
          id: string,
          x: number,
          y: number,
          final: boolean,
          opts?: { debounce?: boolean; delta?: boolean },
        ) => void)
      | null,
  ) => void;
}

interface PendingOverlayFields {
  patch: Partial<Overlay>;
}

const DEBOUNCE_MS = 400;
const UNDO_MS = 6000;
const LABEL_DEFAULT_SIZE = 56;
const LABEL_DEFAULT_COLOR = "#FFFFFF";
const LABEL_DEFAULT_BOX_COLOR = "#000000";
const LABEL_DEFAULT_BOX_OPACITY = 0.6;
const LABEL_DEFAULT_BOX_PADDING = 16;

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function mergeStyle(base: OverlayStyle, patch: Partial<OverlayStyle>): OverlayStyle {
  const nextBox =
    patch.box !== undefined
      ? { ...(base.box ?? {}), ...patch.box }
      : base.box
        ? { ...base.box }
        : undefined;
  return {
    ...base,
    ...patch,
    ...(nextBox !== undefined ? { box: nextBox } : {}),
  };
}

export function OverlayEditor({
  clip,
  locked,
  enqueue,
  playerTime,
  seek,
  selectedId: controlledId,
  onSelectId,
  onDraftOverlays,
  registerFlush,
  registerMove,
}: OverlayEditorProps) {
  const serverOverlays = useMemo(
    () => parseOverlays(clip.overlays ?? []),
    [clip.overlays],
  );
  const clipDuration = useMemo(() => {
    const pieces = normalizeClipPieces(clip.pieces, clip.project_id ?? "");
    const sum = pieces.reduce((acc, p) => acc + Math.max(0, p.end - p.start), 0);
    return Math.max(0.2, sum);
  }, [clip.pieces, clip.project_id]);

  const [internalId, setInternalId] = useState<string | null>(() => {
    const firstLabel = serverOverlays.find((o) => o.type === "label");
    return firstLabel?.id ?? null;
  });
  const selectedId = controlledId !== undefined ? controlledId : internalId;
  const selectId = useCallback(
    (id: string | null) => {
      if (controlledId === undefined) setInternalId(id);
      onSelectId?.(id);
    },
    [controlledId, onSelectId],
  );

  // Auto-select first label if current selection disappeared
  useEffect(() => {
    if (selectedId && serverOverlays.some((o) => o.id === selectedId && o.type === "label")) {
      return;
    }
    const firstLabel = serverOverlays.find((o) => o.type === "label") ?? null;
    const nextId = firstLabel?.id ?? null;
    if (nextId !== selectedId) {
      selectId(nextId);
    }
  }, [selectedId, serverOverlays, selectId]);

  // Pending debounced changes per overlay id
  const [drafts, setDrafts] = useState<Record<string, PendingOverlayFields>>({});
  const draftsRef = useRef<Record<string, PendingOverlayFields>>({});
  draftsRef.current = drafts;
  const unsentRef = useRef<Map<string, Partial<Overlay>>>(new Map());
  const timerRef = useRef<number | null>(null);

  // Controlled text input state for the selected label (saves on blur)
  const [textDraft, setTextDraft] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const sentTextRef = useRef<{ id: string; raw: string; trimmed: string } | null>(null);
  const [xInputDraft, setXInputDraft] = useState<string | null>(null);
  const [yInputDraft, setYInputDraft] = useState<string | null>(null);

  // Undo state for deleted overlays
  const [undoState, setUndoState] = useState<{
    removed: Overlay;
    index: number;
    startedAt: number;
    pending: boolean;
  } | null>(null);

  useEffect(() => {
    if (!undoState) return undefined;
    const t = window.setTimeout(() => setUndoState(null), UNDO_MS);
    return () => window.clearTimeout(t);
  }, [undoState]);

  const displayOverlays = useMemo(() => {
    const keys = Object.keys(drafts);
    if (keys.length === 0 && textDraft === null) return serverOverlays;
    let next = serverOverlays;
    for (const [id, entry] of Object.entries(drafts)) {
      next = updateOverlay(next, id, entry.patch, clipDuration);
    }
    if (textDraft !== null && selectedId) {
      next = updateOverlay(next, selectedId, { text: textDraft }, clipDuration);
    }
    return next;
  }, [serverOverlays, drafts, textDraft, selectedId, clipDuration]);

  const hasDraft = Object.keys(drafts).length > 0 || textDraft !== null;
  useEffect(() => {
    onDraftOverlays?.(hasDraft ? displayOverlays : null);
  }, [hasDraft, displayOverlays, onDraftOverlays]);

  useEffect(() => {
    return () => {
      onDraftOverlays?.(null);
    };
  }, [onDraftOverlays]);

  const flushPending = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (unsentRef.current.size === 0) return;
    const batch = Array.from(unsentRef.current.entries());
    unsentRef.current.clear();

    void enqueue((latest) => {
      let next = parseOverlays(latest.overlays ?? []);
      let changed = false;
      for (const [id, patch] of batch) {
        const cur = next.find((o) => o.id === id);
        if (!cur) continue;
        const mergedPatch: Partial<Overlay> = { ...patch };
        if (patch.style) {
          const nextStyle = mergeStyle(cur.style, patch.style);
          if (typeof nextStyle.size === "number") {
            nextStyle.size = Math.max(16, Math.round(nextStyle.size));
          }
          mergedPatch.style = nextStyle;
        }
        next = updateOverlay(next, id, mergedPatch, clipDuration);
        changed = true;
      }
      return changed ? { overlays: next } : null;
    }).then((updated) => {
      setDrafts((prev) => {
        const next = { ...prev };
        for (const [id, sentPatch] of batch) {
          const cur = next[id];
          if (!cur) continue;
          if (!updated || JSON.stringify(cur.patch) === JSON.stringify(sentPatch)) {
            delete next[id];
          }
        }
        return next;
      });
    });
  }, [enqueue, clipDuration]);

  const flushRef = useRef(flushPending);
  flushRef.current = flushPending;

  useEffect(() => {
    registerFlush?.(() => flushRef.current());
    return () => {
      registerFlush?.(null);
      flushRef.current();
    };
  }, [registerFlush]);

  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const mergeOverlayPatch = (
    base: Partial<Overlay>,
    patch: Partial<Overlay>,
  ): Partial<Overlay> => ({
    ...base,
    ...patch,
    ...(patch.style || base.style
      ? { style: mergeStyle(base.style ?? {}, patch.style ?? {}) }
      : {}),
  });

  const handlePreviewMove = (
    id: string,
    x: number,
    y: number,
    final: boolean,
    opts?: { debounce?: boolean; delta?: boolean },
  ) => {
    if (lockedRef.current) return;
    const existing = draftsRef.current[id]?.patch ?? {};
    let nextX = x;
    let nextY = y;
    if (opts?.delta) {
      const srv = serverOverlays.find((o) => o.id === id);
      const baseX = typeof existing.x === "number" ? existing.x : (srv?.x ?? 0.5);
      const baseY = typeof existing.y === "number" ? existing.y : (srv?.y ?? 0.5);
      nextX = Math.round(clamp(baseX + x, 0, 1) * 10000) / 10000;
      nextY = Math.round(clamp(baseY + y, 0, 1) * 10000) / 10000;
    }
    const merged = mergeOverlayPatch(existing, { x: nextX, y: nextY });
    const nextDrafts = { ...draftsRef.current, [id]: { patch: merged } };
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    if (final || opts?.debounce) {
      unsentRef.current.set(id, merged);
    }
    if (final) {
      flushRef.current();
    } else if (opts?.debounce) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        flushRef.current();
      }, DEBOUNCE_MS);
    }
  };
  const moveRef = useRef(handlePreviewMove);
  moveRef.current = handlePreviewMove;

  useEffect(() => {
    registerMove?.((id, x, y, final, opts) => moveRef.current(id, x, y, final, opts));
    return () => {
      registerMove?.(null);
    };
  }, [registerMove]);

  const schedulePatch = (id: string, patch: Partial<Overlay>) => {
    const existing = draftsRef.current[id]?.patch ?? {};
    const merged = mergeOverlayPatch(existing, patch);
    const nextDrafts = { ...draftsRef.current, [id]: { patch: merged } };
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    unsentRef.current.set(id, merged);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flushRef.current();
    }, DEBOUNCE_MS);
  };

  const applyImmediate = (
    transform: (overlays: Overlay[]) => Overlay[] | null,
    onDone?: (updated: ClipWithStyleOut | null) => void,
  ) => {
    if (locked) return;
    flushRef.current();
    void enqueue((latest) => {
      const parsed = parseOverlays(latest.overlays ?? []);
      const next = transform(parsed);
      return next ? { overlays: next } : null;
    }).then((updated) => {
      onDone?.(updated);
    });
  };

  const selectedOverlay = displayOverlays.find((o) => o.id === selectedId && o.type === "label") ?? null;

  // Reset text and X/Y input drafts when switching selection
  useEffect(() => {
    sentTextRef.current = null;
    setTextDraft(null);
    setTextError(null);
    setXInputDraft(null);
    setYInputDraft(null);
  }, [selectedId]);

  // Drop textDraft once the server holds the last committed text
  useEffect(() => {
    if (textDraft === null || !selectedId) return;
    const srv = serverOverlays.find((o) => o.id === selectedId);
    if (!srv) {
      sentTextRef.current = null;
      setTextDraft(null);
      return;
    }
    const sent = sentTextRef.current;
    if (sent && sent.id === selectedId && srv.text === sent.trimmed && textDraft === sent.raw) {
      sentTextRef.current = null;
      setTextDraft(null);
    }
  }, [serverOverlays, selectedId, textDraft]);

  const commitText = () => {
    if (!selectedOverlay || textDraft === null) return;
    const rawText = textDraft;
    const trimmed = rawText.trim();
    if (!trimmed) {
      setTextError("Teks label tidak boleh kosong.");
      sentTextRef.current = null;
      setTextDraft(null);
      return;
    }
    setTextError(null);
    const serverText = serverOverlays.find((o) => o.id === selectedOverlay.id)?.text ?? "";
    if (trimmed === serverText) {
      sentTextRef.current = null;
      setTextDraft(null);
      return;
    }
    sentTextRef.current = { id: selectedOverlay.id, raw: rawText, trimmed };
    applyImmediate(
      (list) => updateOverlay(list, selectedOverlay.id, { text: trimmed }, clipDuration),
      (updated) => {
        if (!updated) {
          sentTextRef.current = null;
          setTextDraft(null);
          setTextError("Gagal menyimpan teks label.");
        } else {
          setTextDraft((cur) => {
            if (cur === rawText) {
              sentTextRef.current = null;
              return null;
            }
            return cur;
          });
        }
      },
    );
  };

  const handleAddLabel = () => {
    if (locked) return;
    const created = newLabel(playerTime, clipDuration);
    applyImmediate(
      (list) => [...list, created],
      (updated) => {
        if (updated) selectId(created.id);
      },
    );
  };

  const handleDelete = (id: string) => {
    if (locked) return;
    flushRef.current();
    let removedItem: Overlay | null = null;
    let removedIndex = -1;
    void enqueue((latest) => {
      const parsed = parseOverlays(latest.overlays ?? []);
      const res = removeOverlay(parsed, id);
      removedItem = res.removed;
      removedIndex = res.index;
      return res.removed ? { overlays: res.overlays } : null;
    }).then((updated) => {
      if (updated && removedItem) {
        setUndoState({ removed: removedItem, index: removedIndex, startedAt: Date.now(), pending: false });
      }
    });
  };

  const handleUndo = () => {
    if (!undoState || undoState.pending || locked) return;
    const item = undoState.removed;
    const itemIndex = undoState.index;
    setUndoState((prev) => (prev ? { ...prev, pending: true } : null));
    void enqueue((latest) => ({
      overlays: restoreOverlay(parseOverlays(latest.overlays ?? []), item, itemIndex),
    })).then((updated) => {
      if (updated) {
        setUndoState(null);
        if (item.type === "label") selectId(item.id);
      } else {
        setUndoState((prev) => (prev ? { ...prev, pending: false } : null));
      }
    });
  };

  const sizeVal =
    typeof selectedOverlay?.style?.size === "number"
      ? selectedOverlay.style.size
      : LABEL_DEFAULT_SIZE;
  const colorVal =
    typeof selectedOverlay?.style?.color === "string"
      ? selectedOverlay.style.color
      : LABEL_DEFAULT_COLOR;
  const boxEnabled = Boolean(selectedOverlay?.style?.box?.enabled);
  const boxColor =
    typeof selectedOverlay?.style?.box?.color === "string"
      ? selectedOverlay.style.box.color
      : LABEL_DEFAULT_BOX_COLOR;
  const boxOpacity =
    typeof selectedOverlay?.style?.box?.opacity === "number"
      ? selectedOverlay.style.box.opacity
      : LABEL_DEFAULT_BOX_OPACITY;

  return (
    <div className="overlay-editor">
      <div className="overlay-editor-head">
        <h2 className="style-group-title caps">Teks</h2>
        <button
          type="button"
          className="btn-quiet"
          disabled={locked}
          onClick={handleAddLabel}
        >
          Tambah teks
        </button>
      </div>

      {undoState ? (
        <UndoBar
          message="Label dihapus."
          startedAt={undoState.startedAt}
          durationMs={UNDO_MS}
          pending={undoState.pending}
          actionLabel="Urungkan"
          onUndo={handleUndo}
        />
      ) : null}

      {displayOverlays.length === 0 ? (
        <p className="key-footnote">Belum ada label teks pada klip ini.</p>
      ) : (
        <ul className="overlay-editor-list">
          {displayOverlays.map((item) => {
            const isSelected = item.id === selectedId;
            if (item.type === "arrow" || item.type === "emoji") {
              return (
                <li key={item.id} className="overlay-editor-row">
                  <span className="overlay-editor-row-title">
                    {item.type === "arrow" ? "Panah" : "Emoji"}
                  </span>
                  <span className="mono subtitle-clock">
                    {`${formatClock(item.start)}–${formatClock(item.end)}`}
                  </span>
                  <button
                    type="button"
                    className="link-act is-sub"
                    disabled={locked}
                    onClick={() => handleDelete(item.id)}
                  >
                    Hapus
                  </button>
                </li>
              );
            }
            return (
              <li
                key={item.id}
                className={`overlay-editor-row${isSelected ? " is-selected" : ""}`}
              >
                <button
                  type="button"
                  className="overlay-editor-select"
                  aria-label={`Pilih label: ${item.text?.trim() || "Teks baru"}, ${formatClock(item.start)}–${formatClock(item.end)}`}
                  onClick={() => {
                    selectId(item.id);
                    seek(item.start);
                  }}
                >
                  <span className="overlay-editor-row-title">
                    {item.text?.trim() || "Teks baru"}
                  </span>
                  <span className="mono subtitle-clock">
                    {`${formatClock(item.start)}–${formatClock(item.end)}`}
                  </span>
                </button>
                <button
                  type="button"
                  className="link-act is-sub"
                  disabled={locked}
                  onClick={() => handleDelete(item.id)}
                >
                  Hapus
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {selectedOverlay ? (
        <div className="overlay-editor-detail">
          {textError ? <StatusNotice role="alert" title="TEKS KOSONG" message={textError} /> : null}

          <label className="style-field">
            <span className="style-label">Teks</span>
            <input
              type="text"
              aria-label="Teks label"
              value={textDraft !== null ? textDraft : (selectedOverlay.text ?? "")}
              disabled={locked}
              onChange={(e) => setTextDraft(e.target.value)}
              onBlur={commitText}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitText();
                } else if (e.key === "Escape") {
                  setTextDraft(null);
                  setTextError(null);
                }
              }}
            />
          </label>

          <div className="subtitle-row-time">
            <div className="subtitle-time-group">
              <span className="style-label">Awal</span>
              <span className="mono subtitle-clock">{formatClock(selectedOverlay.start)}</span>
              <button
                type="button"
                className="btn-quiet subtitle-nudge-btn"
                aria-label="Geser awal label mundur 0,1 detik"
                disabled={locked}
                onClick={() =>
                  applyImmediate((list) => {
                    const cur = list.find((o) => o.id === selectedOverlay.id);
                    if (!cur) return null;
                    return updateOverlay(
                      list,
                      selectedOverlay.id,
                      { start: cur.start - OVERLAY_NUDGE_SEC },
                      clipDuration,
                    );
                  })
                }
              >
                -
              </button>
              <button
                type="button"
                className="btn-quiet subtitle-nudge-btn"
                aria-label="Geser awal label maju 0,1 detik"
                disabled={locked}
                onClick={() =>
                  applyImmediate((list) => {
                    const cur = list.find((o) => o.id === selectedOverlay.id);
                    if (!cur) return null;
                    return updateOverlay(
                      list,
                      selectedOverlay.id,
                      { start: cur.start + OVERLAY_NUDGE_SEC },
                      clipDuration,
                    );
                  })
                }
              >
                +
              </button>
              <button
                type="button"
                className="link-act is-sub"
                disabled={locked}
                onClick={() =>
                  applyImmediate((list) =>
                    updateOverlay(list, selectedOverlay.id, { start: playerTime }, clipDuration),
                  )
                }
              >
                Awal di sini
              </button>
            </div>

            <div className="subtitle-time-group">
              <span className="style-label">Akhir</span>
              <span className="mono subtitle-clock">{formatClock(selectedOverlay.end)}</span>
              <button
                type="button"
                className="btn-quiet subtitle-nudge-btn"
                aria-label="Geser akhir label mundur 0,1 detik"
                disabled={locked}
                onClick={() =>
                  applyImmediate((list) => {
                    const cur = list.find((o) => o.id === selectedOverlay.id);
                    if (!cur) return null;
                    return updateOverlay(
                      list,
                      selectedOverlay.id,
                      { end: cur.end - OVERLAY_NUDGE_SEC },
                      clipDuration,
                    );
                  })
                }
              >
                -
              </button>
              <button
                type="button"
                className="btn-quiet subtitle-nudge-btn"
                aria-label="Geser akhir label maju 0,1 detik"
                disabled={locked}
                onClick={() =>
                  applyImmediate((list) => {
                    const cur = list.find((o) => o.id === selectedOverlay.id);
                    if (!cur) return null;
                    return updateOverlay(
                      list,
                      selectedOverlay.id,
                      { end: cur.end + OVERLAY_NUDGE_SEC },
                      clipDuration,
                    );
                  })
                }
              >
                +
              </button>
              <button
                type="button"
                className="link-act is-sub"
                disabled={locked}
                onClick={() =>
                  applyImmediate((list) =>
                    updateOverlay(list, selectedOverlay.id, { end: playerTime }, clipDuration),
                  )
                }
              >
                Akhir di sini
              </button>
            </div>
          </div>

          <div className="style-field-grid">
            <label className="style-field">
              <span className="style-label">Ukuran</span>
              <input
                type="number"
                aria-label="Ukuran label"
                min={16}
                max={200}
                value={sizeVal}
                disabled={locked}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n > 0) {
                    schedulePatch(selectedOverlay.id, { style: { size: Math.round(n) } });
                  }
                }}
              />
            </label>

            <label className="style-field">
              <span className="style-label">Warna teks</span>
              <input
                type="color"
                className="style-color-input"
                aria-label="Warna teks label"
                value={colorVal}
                disabled={locked}
                onChange={(e) =>
                  schedulePatch(selectedOverlay.id, { style: { color: e.target.value } })
                }
              />
            </label>

            <label className="style-field">
              <span className="style-label">Posisi X (%)</span>
              <input
                type="number"
                aria-label="Posisi X (%)"
                min={0}
                max={100}
                value={xInputDraft !== null ? xInputDraft : String(Math.round(selectedOverlay.x * 100))}
                disabled={locked}
                onChange={(e) => {
                  const raw = e.target.value;
                  setXInputDraft(raw);
                  if (raw.trim() === "") return;
                  const n = Number(raw);
                  if (Number.isFinite(n)) {
                    const pct = clamp(n, 0, 100);
                    schedulePatch(selectedOverlay.id, { x: pct / 100 });
                  }
                }}
                onBlur={() => setXInputDraft(null)}
              />
            </label>

            <label className="style-field">
              <span className="style-label">Posisi Y (%)</span>
              <input
                type="number"
                aria-label="Posisi Y (%)"
                min={0}
                max={100}
                value={yInputDraft !== null ? yInputDraft : String(Math.round(selectedOverlay.y * 100))}
                disabled={locked}
                onChange={(e) => {
                  const raw = e.target.value;
                  setYInputDraft(raw);
                  if (raw.trim() === "") return;
                  const n = Number(raw);
                  if (Number.isFinite(n)) {
                    const pct = clamp(n, 0, 100);
                    schedulePatch(selectedOverlay.id, { y: pct / 100 });
                  }
                }}
                onBlur={() => setYInputDraft(null)}
              />
            </label>
          </div>

          <div className="style-field-grid">
            <label className="style-check">
              <input
                type="checkbox"
                aria-label="Kotak latar"
                checked={boxEnabled}
                disabled={locked}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  applyImmediate((list) => {
                    const cur = list.find((o) => o.id === selectedOverlay.id);
                    if (!cur) return null;
                    const nextStyle = mergeStyle(cur.style, {
                      size: typeof cur.style?.size === "number" ? cur.style.size : LABEL_DEFAULT_SIZE,
                      color: typeof cur.style?.color === "string" ? cur.style.color : LABEL_DEFAULT_COLOR,
                      box: {
                        enabled,
                        color:
                          typeof cur.style?.box?.color === "string"
                            ? cur.style.box.color
                            : LABEL_DEFAULT_BOX_COLOR,
                        opacity:
                          typeof cur.style?.box?.opacity === "number"
                            ? cur.style.box.opacity
                            : LABEL_DEFAULT_BOX_OPACITY,
                        ...(typeof cur.style?.box?.padding === "number"
                          ? {}
                          : { padding: LABEL_DEFAULT_BOX_PADDING }),
                      },
                    });
                    return updateOverlay(list, selectedOverlay.id, { style: nextStyle }, clipDuration);
                  });
                }}
              />
              <span>Kotak latar</span>
            </label>

            {boxEnabled ? (
              <>
                <label className="style-field">
                  <span className="style-label">Warna kotak</span>
                  <input
                    type="color"
                    className="style-color-input"
                    aria-label="Warna kotak label"
                    value={boxColor}
                    disabled={locked}
                    onChange={(e) =>
                      schedulePatch(selectedOverlay.id, {
                        style: { box: { color: e.target.value } },
                      })
                    }
                  />
                </label>

                <label className="style-field">
                  <span className="style-label">{`Kepekatan kotak (${Math.round(boxOpacity * 100)}%)`}</span>
                  <input
                    type="range"
                    aria-label="Kepekatan kotak"
                    min={0}
                    max={1}
                    step={0.05}
                    value={boxOpacity}
                    disabled={locked}
                    onChange={(e) =>
                      schedulePatch(selectedOverlay.id, {
                        style: { box: { opacity: Number(e.target.value) } },
                      })
                    }
                  />
                </label>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
