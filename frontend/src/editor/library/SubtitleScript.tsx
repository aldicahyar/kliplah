import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { SubtitleLine } from "../../api/clips";
import { activeLineId, countMatches, formatClock } from "../../lib/subtitleEdit";
import type { DocContext, EditAction } from "../doc";
import { lineLanguage } from "../keyword/keywordDoc";
import type { Selection } from "../selection";
import { LineColorButton } from "./keyword/LineColorButton";
import { LineKeywords } from "./keyword/LineKeywords";

export interface SubtitleScriptProps {
  subtitles: SubtitleLine[];
  /** Shows the words of every line as buttons that mark them. */
  keywordMode: boolean;
  ctx: DocContext;
  locked: boolean;
  playerTime: number;
  playerPlaying?: boolean;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  seek: (t: number) => void;
  dispatch: (action: EditAction) => void;
}

export const SubtitleScript = memo(function SubtitleScript({
  subtitles,
  keywordMode,
  ctx,
  locked,
  playerTime,
  playerPlaying = false,
  selection,
  onSelect,
  seek,
  dispatch,
}: SubtitleScriptProps) {
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const rowRefs = useRef<Record<number, HTMLLIElement | null>>({});
  const skipBlurRef = useRef<number | null>(null);

  const lines = subtitles;
  const activeId = useMemo(() => activeLineId(lines, playerTime), [lines, playerTime]);
  const matchCount = useMemo(() => countMatches(lines, findText), [lines, findText]);

  useEffect(() => {
    setDrafts((prev) => {
      let changed = false;
      const next: Record<number, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        const id = Number(k);
        const line = lines.find((l) => l.id === id);
        if (!line || line.text === v.trim()) {
          changed = true;
          continue;
        }
        next[id] = v;
      }
      return changed ? next : prev;
    });
  }, [lines]);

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

  const commitText = (id: number, raw: string, savedText: string) => {
    if (locked) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      setError("Teks baris tidak boleh kosong. Pakai Hapus baris bila ingin membuangnya.");
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    setError(null);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (trimmed !== savedText) {
      dispatch({ type: "updateLine", id, text: trimmed });
    }
  };

  return (
    <div ref={containerRef} className="editor-lib-section editor-script">
      <div className="editor-script-find">
        <input
          type="text"
          placeholder="Cari kata"
          value={findText}
          disabled={locked}
          onChange={(e) => setFindText(e.target.value)}
        />
        <input
          type="text"
          placeholder="Ganti dengan"
          value={replaceText}
          disabled={locked}
          onChange={(e) => setReplaceText(e.target.value)}
        />
        <button
          type="button"
          className="editor-btn"
          disabled={locked || matchCount === 0}
          onClick={() =>
            dispatch({ type: "replaceAllText", find: findText, replace: replaceText })
          }
        >
          {`Ganti semua (${matchCount})`}
        </button>
      </div>

      {error ? (
        <p className="editor-field-error" role="alert">
          {error}
        </p>
      ) : null}

      <ul className="editor-script-list">
        {lines.map((line, index) => {
          const isActive = line.id === activeId;
          const isSelected = selection?.kind === "line" && selection.id === line.id;
          const value = drafts[line.id] ?? line.text;
          const words = line.words ?? [];

          return (
            <li
              key={line.id}
              ref={(el) => {
                rowRefs.current[line.id] = el;
              }}
              className={`editor-script-row${isActive ? " is-active" : ""}${
                isSelected ? " is-selected" : ""
              }`}
            >
              <div className="editor-script-row-head">
                <button
                  type="button"
                  className="editor-script-time tabular"
                  onClick={() => {
                    seek(line.start);
                    onSelect({ kind: "line", id: line.id });
                  }}
                >
                  {formatClock(line.start)}
                </button>
                {line.edited ? <span className="editor-script-badge">DISUNTING</span> : null}
              </div>

              {keywordMode ? (
                <LineKeywords
                  id={line.id}
                  number={index + 1}
                  text={line.text}
                  language={lineLanguage(line, ctx)}
                  marks={line.marks}
                  locked={locked}
                  dispatch={dispatch}
                />
              ) : words.length > 0 ? (
                <div className="editor-script-words" aria-hidden="true">
                  {words.map((w, wi) => {
                    const nextStart = words[wi + 1]?.start ?? line.end;
                    const wordActive =
                      isActive && playerTime >= w.start && playerTime < nextStart;
                    return (
                      <span
                        key={`${wi}-${w.w}`}
                        className={wordActive ? "is-active-word" : undefined}
                      >
                        {wi > 0 ? ` ${w.w}` : w.w}
                      </span>
                    );
                  })}
                </div>
              ) : null}

              <input
                ref={(el) => {
                  inputRefs.current[line.id] = el;
                }}
                type="text"
                className="editor-script-input"
                aria-label={`Teks baris ${index + 1}`}
                value={value}
                disabled={locked}
                onFocus={() => onSelect({ kind: "line", id: line.id })}
                onChange={(e) =>
                  setDrafts((prev) => ({ ...prev, [line.id]: e.target.value }))
                }
                onBlur={() => {
                  if (skipBlurRef.current === line.id) {
                    skipBlurRef.current = null;
                    return;
                  }
                  commitText(line.id, drafts[line.id] ?? line.text, line.text);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    skipBlurRef.current = line.id;
                    commitText(line.id, drafts[line.id] ?? line.text, line.text);
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    skipBlurRef.current = line.id;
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
                <p className="key-footnote">{line.text_original}</p>
              ) : null}

              <div className="editor-script-row-actions">
                <button
                  type="button"
                  className="editor-btn"
                  disabled={locked}
                  onClick={() => {
                    const input = inputRefs.current[line.id];
                    const cursor =
                      input && typeof input.selectionStart === "number"
                        ? input.selectionStart
                        : Math.floor(line.text.length / 2);
                    dispatch({ type: "splitLine", id: line.id, cursor });
                  }}
                >
                  Pisah di kursor
                </button>
                {index < lines.length - 1 ? (
                  <button
                    type="button"
                    className="editor-btn"
                    disabled={locked}
                    onClick={() => dispatch({ type: "mergeLine", id: line.id })}
                  >
                    Gabung
                  </button>
                ) : null}
                <button
                  type="button"
                  className="editor-btn"
                  disabled={locked}
                  onClick={() => dispatch({ type: "removeLine", id: line.id })}
                >
                  Hapus baris
                </button>
                <LineColorButton line={line} number={index + 1} locked={locked} dispatch={dispatch} />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
});
