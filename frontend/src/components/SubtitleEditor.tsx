import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipPatch, ClipWithStyleOut, SubtitleLine } from "../api/clips";
import { normalizeClipPieces } from "../lib/clipPreview";
import {
  NUDGE_SEC,
  activeLineId,
  canNudge,
  countMatches,
  formatClock,
  mergeWithNext,
  removeLine,
  replaceAll,
  restoreLine,
  setLineTime,
  splitLine,
} from "../lib/subtitleEdit";
import { StatusNotice } from "./StatusNotice";
import { UndoBar } from "./UndoBar";

export interface SubtitleEditorProps {
  clip: ClipWithStyleOut;
  locked: boolean;
  enqueue: (
    build: (latest: ClipWithStyleOut) => ClipPatch | null,
    opts?: { kind?: "trim" | "other" },
  ) => Promise<ClipWithStyleOut | null>;
  playerTime: number;
  playerPlaying?: boolean;
  seek: (t: number) => void;
  language?: string | null;
}

interface UndoState {
  message: string;
  startedAt: number;
  restore: (current: SubtitleLine[]) => SubtitleLine[];
}

const UNDO_MS = 6000;

function clipDuration(clip: ClipWithStyleOut): number {
  const pieces = normalizeClipPieces(clip.pieces, clip.project_id ?? "");
  return pieces.reduce((acc, p) => acc + Math.max(0, p.end - p.start), 0);
}

function nextFreeId(lines: SubtitleLine[]): number {
  return lines.reduce((max, l) => Math.max(max, l.id), -1) + 1;
}

export function SubtitleEditor({
  clip,
  locked,
  enqueue,
  playerTime,
  playerPlaying = false,
  seek,
  language = null,
}: SubtitleEditorProps) {
  const lines = useMemo(() => (clip.subtitles ?? []) as SubtitleLine[], [clip.subtitles]);
  const duration = useMemo(() => clipDuration(clip), [clip]);
  const subtitleEnabled =
    (clip.effective_style as { subtitle?: { enabled?: boolean } } | undefined)?.subtitle?.enabled !== false;

  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [undoState, setUndoState] = useState<UndoState | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const rowRefs = useRef<Record<number, HTMLLIElement | null>>({});
  const skipBlurSaveRef = useRef<number | null>(null);

  // Keep drafts across unrelated save responses: drop only drafts whose line is gone or whose text the server
  // now holds (spec 5.5; V11a verification X, Penting 2).
  useEffect(() => {
    setDrafts((prev) => {
      let changed = false;
      const next: Record<number, string> = {};
      for (const [key, value] of Object.entries(prev)) {
        const id = Number(key);
        const line = lines.find((l) => l.id === id);
        if (!line || line.text === value.trim()) {
          changed = true;
          continue;
        }
        next[id] = value;
      }
      return changed ? next : prev;
    });
  }, [lines]);

  const clearDraft = (id: number, onlyIf?: string) => {
    setDrafts((prev) => {
      if (!(id in prev)) return prev;
      if (onlyIf !== undefined && prev[id] !== onlyIf) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  useEffect(() => {
    if (!undoState) return;
    const timer = window.setTimeout(() => setUndoState(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undoState]);

  const activeId = useMemo(() => activeLineId(lines, playerTime), [lines, playerTime]);

  useEffect(() => {
    if (!playerPlaying || activeId === null) return;
    const activeEl = document.activeElement;
    if (activeEl && containerRef.current?.contains(activeEl)) {
      const tag = activeEl.tagName.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
    }
    const rowEl = rowRefs.current[activeId];
    if (!rowEl?.scrollIntoView) return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    rowEl.scrollIntoView({
      block: "nearest",
      behavior: reduced ? "auto" : "smooth",
    });
  }, [activeId, playerPlaying]);

  const matchCount = useMemo(() => countMatches(lines, findText), [lines, findText]);

  const commitLineText = (id: number, rawValue: string, savedText: string) => {
    if (locked) return;
    const trimmed = rawValue.trim();
    if (!trimmed) {
      setLocalError("Teks baris tidak boleh kosong. Pakai Hapus baris bila ingin membuangnya.");
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    setLocalError(null);
    if (trimmed === savedText) {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    void enqueue((latest) => {
      const latestLines = (latest.subtitles ?? []) as SubtitleLine[];
      if (!latestLines.some((l) => l.id === id)) {
        setLocalError("Baris sudah berubah; coba lagi.");
        return null;
      }
      return {
        subtitles: latestLines.map((l) => (l.id === id ? { ...l, text: trimmed } : l)),
      };
    }).then((updated) => {
      // null = failed or skipped: show the server text again (spec 5.5). On success drop the draft only if the
      // user has not typed further since this save was queued.
      if (updated === null) clearDraft(id);
      else clearDraft(id, rawValue);
    });
  };

  const handleTimeChange = (id: number, edge: "start" | "end", nextValue: number) => {
    if (locked) return;
    setLocalError(null);
    void enqueue((latest) => {
      const latestLines = (latest.subtitles ?? []) as SubtitleLine[];
      if (!latestLines.some((l) => l.id === id)) {
        setLocalError("Baris sudah berubah; coba lagi.");
        return null;
      }
      const dur = clipDuration(latest);
      return {
        subtitles: setLineTime(latestLines, id, edge, nextValue, dur),
      };
    });
  };

  const handleSplit = (id: number) => {
    if (locked) return;
    const input = inputRefs.current[id];
    const currentLine = lines.find((l) => l.id === id);
    if (!currentLine) return;
    const text = drafts[id] ?? currentLine.text;
    const cursor = input?.selectionStart ?? Math.floor(text.length / 2);
    const leftTrim = text.slice(0, cursor).trim();
    const rightTrim = text.slice(cursor).trim();
    if (!leftTrim || !rightTrim) return;

    setLocalError(null);
    void enqueue((latest) => {
      const latestLines = (latest.subtitles ?? []) as SubtitleLine[];
      if (!latestLines.some((l) => l.id === id)) {
        setLocalError("Baris sudah berubah; coba lagi.");
        return null;
      }
      const withDraft = latestLines.map((l) => (l.id === id ? { ...l, text } : l));
      const nextId = nextFreeId(withDraft);
      const next = splitLine(withDraft, id, cursor, nextId, language);
      if (next === withDraft) return null;
      return { subtitles: next };
    }).then(() => clearDraft(id));
  };

  const handleMerge = (id: number) => {
    if (locked) return;
    setLocalError(null);
    void enqueue((latest) => {
      const latestLines = (latest.subtitles ?? []) as SubtitleLine[];
      const idx = latestLines.findIndex((l) => l.id === id);
      if (idx === -1 || idx >= latestLines.length - 1) {
        setLocalError("Baris sudah berubah; coba lagi.");
        return null;
      }
      return { subtitles: mergeWithNext(latestLines, id, language) };
    });
  };

  const handleDelete = (id: number) => {
    if (locked) return;
    setLocalError(null);
    const target = lines.find((l) => l.id === id);
    if (!target) return;

    void enqueue((latest) => {
      const latestLines = (latest.subtitles ?? []) as SubtitleLine[];
      if (!latestLines.some((l) => l.id === id)) {
        setLocalError("Baris sudah berubah; coba lagi.");
        return null;
      }
      const { lines: nextLines, removed, index } = removeLine(latestLines, id);
      setUndoState({
        message: "Baris dihapus.",
        startedAt: Date.now(),
        restore: (current) => restoreLine(current, removed, index),
      });
      return { subtitles: nextLines };
    });
  };

  const handleReplaceAll = () => {
    if (locked || !findText || matchCount === 0) return;
    setLocalError(null);
    const needle = findText;
    const replacement = replaceText;
    void enqueue((latest) => {
      const latestLines = (latest.subtitles ?? []) as SubtitleLine[];
      const snapshot = latestLines.map((l) => ({ ...l }));
      const { lines: nextLines, changed } = replaceAll(latestLines, needle, replacement);
      if (changed === 0) return null;
      setUndoState({
        message: `${changed} baris diubah.`,
        startedAt: Date.now(),
        restore: () => snapshot,
      });
      return { subtitles: nextLines };
    });
  };

  const handleUndo = () => {
    if (locked || !undoState) return;
    const restore = undoState.restore;
    setUndoState(null);
    void enqueue((latest) => ({
      subtitles: restore((latest.subtitles ?? []) as SubtitleLine[]),
    }));
  };

  return (
    <div ref={containerRef} className="subtitle-editor">
      {!subtitleEnabled ? (
        <StatusNotice
          role="status"
          title="SUBTITEL NONAKTIF"
          message="Subtitel sedang dimatikan di Gaya; perubahan baru terlihat bila dinyalakan."
        />
      ) : null}

      {localError ? <StatusNotice role="alert" title="SUBTITEL" message={localError} /> : null}

      {undoState ? (
        <UndoBar
          message={undoState.message}
          startedAt={undoState.startedAt}
          durationMs={UNDO_MS}
          pending={locked}
          actionLabel="Urungkan"
          onUndo={handleUndo}
        />
      ) : null}

      <div className="subtitle-find-bar" role="group" aria-label="Cari dan ganti">
        <span className="caps subtitle-find-label">Cari dan ganti</span>
        <input
          type="text"
          className="field-input subtitle-find-input"
          aria-label="Cari kata"
          placeholder="Cari kata..."
          value={findText}
          disabled={locked}
          onChange={(e) => setFindText(e.target.value)}
        />
        <span className="key-footnote" aria-hidden="true">
          {"->"}
        </span>
        <input
          type="text"
          className="field-input subtitle-find-input"
          aria-label="Ganti dengan"
          placeholder="Ganti dengan..."
          value={replaceText}
          disabled={locked}
          onChange={(e) => setReplaceText(e.target.value)}
        />
        <button
          type="button"
          className="btn-outline"
          disabled={locked || matchCount === 0}
          onClick={handleReplaceAll}
        >
          {`Ganti semua (${matchCount})`}
        </button>
      </div>

      {lines.length === 0 ? (
        <p className="key-footnote">Belum ada baris subtitel untuk klip ini.</p>
      ) : (
        <ol className="subtitle-list">
          {lines.map((line, index) => {
            const draft = drafts[line.id] ?? line.text;
            const isActive = activeId === line.id;
            const canStartMinus = !locked && canNudge(lines, line.id, "start", -NUDGE_SEC, duration);
            const canStartPlus = !locked && canNudge(lines, line.id, "start", NUDGE_SEC, duration);
            const canEndMinus = !locked && canNudge(lines, line.id, "end", -NUDGE_SEC, duration);
            const canEndPlus = !locked && canNudge(lines, line.id, "end", NUDGE_SEC, duration);

            return (
              <li
                key={line.id}
                ref={(el) => {
                  rowRefs.current[line.id] = el;
                }}
                className={`subtitle-row${isActive ? " is-active" : ""}`}
                onClick={(e) => {
                  const tag = (e.target as HTMLElement).tagName.toLowerCase();
                  if (tag === "input" || tag === "button") return;
                  seek(line.start);
                }}
              >
                <div className="subtitle-row-time">
                  <span className="subtitle-time-group">
                    <span className="tabular subtitle-clock">{formatClock(line.start)}</span>
                    <button
                      type="button"
                      className="btn-outline subtitle-nudge-btn"
                      aria-label={`Geser awal baris ${index + 1} mundur 0,1 detik`}
                      disabled={!canStartMinus}
                      onClick={() => handleTimeChange(line.id, "start", line.start - NUDGE_SEC)}
                    >
                      -
                    </button>
                    <button
                      type="button"
                      className="btn-outline subtitle-nudge-btn"
                      aria-label={`Geser awal baris ${index + 1} maju 0,1 detik`}
                      disabled={!canStartPlus}
                      onClick={() => handleTimeChange(line.id, "start", line.start + NUDGE_SEC)}
                    >
                      +
                    </button>
                  </span>

                  <span className="subtitle-time-group">
                    <span className="tabular subtitle-clock">{formatClock(line.end)}</span>
                    <button
                      type="button"
                      className="btn-outline subtitle-nudge-btn"
                      aria-label={`Geser akhir baris ${index + 1} mundur 0,1 detik`}
                      disabled={!canEndMinus}
                      onClick={() => handleTimeChange(line.id, "end", line.end - NUDGE_SEC)}
                    >
                      -
                    </button>
                    <button
                      type="button"
                      className="btn-outline subtitle-nudge-btn"
                      aria-label={`Geser akhir baris ${index + 1} maju 0,1 detik`}
                      disabled={!canEndPlus}
                      onClick={() => handleTimeChange(line.id, "end", line.end + NUDGE_SEC)}
                    >
                      +
                    </button>
                  </span>

                  <span className="subtitle-here-group">
                    <button
                      type="button"
                      className="link-act is-sub"
                      disabled={locked}
                      onClick={() => handleTimeChange(line.id, "start", playerTime)}
                    >
                      Awal di sini
                    </button>
                    <button
                      type="button"
                      className="link-act is-sub"
                      disabled={locked}
                      onClick={() => handleTimeChange(line.id, "end", playerTime)}
                    >
                      Akhir di sini
                    </button>
                    {line.edited ? <span className="caps subtitle-edited-tag">disunting</span> : null}
                  </span>
                </div>

                <input
                  ref={(el) => {
                    inputRefs.current[line.id] = el;
                  }}
                  type="text"
                  className="field-input subtitle-text-input"
                  aria-label={`Teks baris ${index + 1}`}
                  value={draft}
                  disabled={locked}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [line.id]: e.target.value }))}
                  onBlur={(e) => {
                    if (skipBlurSaveRef.current === line.id) {
                      skipBlurSaveRef.current = null;
                      return;
                    }
                    commitLineText(line.id, e.currentTarget.value, line.text);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitLineText(line.id, e.currentTarget.value, line.text);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      skipBlurSaveRef.current = line.id;
                      setDrafts((prev) => {
                        const next = { ...prev };
                        delete next[line.id];
                        return next;
                      });
                      e.currentTarget.blur();
                    }
                  }}
                />

                {line.source === "translated" && line.text_original ? (
                  <p className="key-footnote subtitle-original-text">{line.text_original}</p>
                ) : null}

                <div className="subtitle-row-actions">
                  <button
                    type="button"
                    className="link-act is-sub"
                    disabled={locked}
                    onClick={() => handleSplit(line.id)}
                  >
                    Pisah di kursor
                  </button>
                  {index < lines.length - 1 ? (
                    <button
                      type="button"
                      className="link-act is-sub"
                      disabled={locked}
                      onClick={() => handleMerge(line.id)}
                    >
                      Gabung dengan berikutnya
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="link-act is-sub"
                    disabled={locked}
                    onClick={() => handleDelete(line.id)}
                  >
                    Hapus baris
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
