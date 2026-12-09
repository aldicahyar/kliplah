import { useEffect, useRef, useState } from "react";

export interface HookEditorProps {
  hookText: string;
  hookOptions: string[];
  edited: boolean;
  disabled?: boolean;
  error?: string | null;
  editing: boolean;
  onStartEdit: () => void;
  onCancel: () => void;
  onSave: (text: string) => void;
  onPickOption: (text: string) => void;
}

export function HookEditor({
  hookText,
  hookOptions,
  edited,
  disabled = false,
  error = null,
  editing,
  onStartEdit,
  onCancel,
  onSave,
  onPickOption,
}: HookEditorProps) {
  const [draft, setDraft] = useState(hookText);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (editing) {
      cancelledRef.current = false;
      setDraft(hookText);
      const input = inputRef.current;
      if (input) {
        input.focus();
      }
    }
  }, [editing, hookText]);

  return (
    <div className="hook-picker" role="group" aria-label="Pilihan hook">
      <div className="hook-editor-head">
        <span className="caps hook-picker-label">HOOK</span>
        {!editing ? (
          <button
            type="button"
            className="link-act is-sub"
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              onStartEdit();
            }}
          >
            Tulis sendiri
          </button>
        ) : null}
      </div>

      {editing ? (
        <input
          ref={inputRef}
          type="text"
          className="hook-editor-input"
          aria-label="Tulis hook sendiri"
          value={draft}
          disabled={disabled}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              onSave(draft);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopPropagation();
              cancelledRef.current = true;
              onCancel();
            }
          }}
          onBlur={() => {
            if (!cancelledRef.current) {
              onSave(draft);
            }
          }}
        />
      ) : (
        <div className="hook-editor-current">
          <button
            type="button"
            className="hook-editor-text-btn"
            aria-label={`Sunting hook: ${hookText.trim() || "kosong"}`}
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              onStartEdit();
            }}
          >
            {hookText.trim() || "Tulis hook..."}
          </button>
          {edited ? <span className="key-footnote hook-edited-tag">(diubah tangan)</span> : null}
        </div>
      )}

      {hookOptions.length > 0 ? (
        <div className="hook-options-row">
          <span className="key-footnote">Pilihan AI:</span>
          <div className="hook-options">
            {hookOptions.map((option, idx) => {
              const isActive = option.trim() === hookText.trim();
              return (
                <button
                  key={`${idx}-${option}`}
                  type="button"
                  className={`hook-option${isActive ? " is-active" : ""}`}
                  aria-pressed={isActive}
                  disabled={disabled}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isActive) {
                      onPickOption(option);
                    }
                  }}
                >
                  {option}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="clip-hook-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
