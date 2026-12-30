import { useState } from "react";
import { useNotice } from "../../../components/notice/NoticeProvider";
import { CoverError } from "./CoverNotes";

export interface PromptTextProps {
  label: string;
  text: string;
  /** What to do with it. */
  hint: string;
}

/** A prompt for a service outside Kliplah, to be copied by hand or with a button. */
export function PromptText({ label, text, hint }: PromptTextProps) {
  const { pushNotice } = useNotice();
  const [error, setError] = useState<string | null>(null);
  const copy = async () => {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      pushNotice({ message: "Prompt disalin." });
    } catch {
      setError("Prompt gagal disalin. Pilih teksnya, lalu salin sendiri.");
    }
  };
  return (
    <>
      <label className="editor-field">
        <span>{label}</span>
        <textarea className="cover-prompt" rows={5} readOnly value={text} />
      </label>
      <button type="button" className="editor-btn" onClick={() => void copy()}>
        Salin
      </button>
      <CoverError text={error} />
      <p className="key-footnote">{hint}</p>
    </>
  );
}
