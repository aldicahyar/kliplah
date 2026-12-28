import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

export interface PresetNameFormProps {
  initialName: string;
  pending: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

export function PresetNameForm({
  initialName,
  pending,
  error,
  onSubmit,
  onCancel,
}: PresetNameFormProps) {
  const [name, setName] = useState(initialName);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending || !name.trim()) return;
    // The pressed button is about to be disabled, which would drop focus to the page and its editor shortcuts.
    inputRef.current?.focus();
    onSubmit(name);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!pending) onCancel();
    }
  };

  return (
    <form className="preset-name-form" onSubmit={handleSubmit}>
      <label className="editor-field">
        <span>Nama preset</span>
        <input
          ref={inputRef}
          type="text"
          value={name}
          autoFocus
          readOnly={pending}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={handleKeyDown}
        />
      </label>
      <div className="preset-name-actions">
        <button type="submit" className="editor-btn" disabled={pending || !name.trim()}>
          Simpan
        </button>
        <button type="button" className="editor-btn" disabled={pending} onClick={onCancel}>
          Batal
        </button>
      </div>
      {error ? (
        <p className="editor-field-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
