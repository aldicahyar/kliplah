/** Texts that screen readers hear by themselves, shared by the parts of the cover menu. */

/** Always in the page, also when empty, so that a text put into it is read out. */
export function CoverStatus({ text }: { text: string | null }) {
  return (
    <p className="cover-status key-footnote" role="status">
      {text}
    </p>
  );
}

export function CoverError({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="editor-field-error" role="alert">
      {text}
    </p>
  );
}
