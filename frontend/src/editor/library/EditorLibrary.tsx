import type { DocContext, EditAction, EditDoc } from "../doc";
import type { Selection } from "../selection";
import { LayoutLibrary } from "./LayoutLibrary";
import { LogoLibrary } from "./LogoLibrary";
import { StyleLibrary } from "./StyleLibrary";
import { SubtitleScript } from "./SubtitleScript";
import { TextLibrary } from "./TextLibrary";

export type EditorCategory = "teks" | "subtitel" | "logo" | "bingkai" | "gaya";

export const EDITOR_CATEGORIES: ReadonlyArray<{ id: EditorCategory; label: string }> = [
  { id: "teks", label: "Teks" },
  { id: "subtitel", label: "Subtitel" },
  { id: "logo", label: "Logo" },
  { id: "bingkai", label: "Bingkai" },
  { id: "gaya", label: "Gaya" },
];

export function parseEditorCategory(raw: string | null): EditorCategory {
  if (raw === "subtitel" || raw === "logo" || raw === "bingkai" || raw === "gaya") {
    return raw;
  }
  return "teks";
}

export interface EditorLibraryProps {
  category: EditorCategory;
  onCategory: (cat: EditorCategory) => void;
  clipId: string;
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  playerTime: number;
  playerPlaying?: boolean;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  seek: (t: number) => void;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
  projectStyle: Record<string, unknown>;
}

export function EditorLibrary({
  category,
  onCategory,
  clipId,
  doc,
  ctx,
  locked,
  playerTime,
  playerPlaying,
  selection,
  onSelect,
  seek,
  dispatch,
  preview,
  commit,
  projectStyle,
}: EditorLibraryProps) {
  return (
    <div className="editor-library-inner">
      <nav className="editor-library-rail" aria-label="Kategori pustaka">
        {EDITOR_CATEGORIES.map((item) => {
          const active = item.id === category;
          return (
            <button
              key={item.id}
              type="button"
              className={`editor-library-cat${active ? " is-active" : ""}`}
              aria-pressed={active}
              onClick={() => onCategory(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="editor-library-body">
        {category === "teks" ? (
          <TextLibrary
            locked={locked}
            playerTime={playerTime}
            dispatch={dispatch}
            onSelect={onSelect}
          />
        ) : category === "subtitel" ? (
          <SubtitleScript
            doc={doc}
            locked={locked}
            playerTime={playerTime}
            playerPlaying={playerPlaying}
            selection={selection}
            onSelect={onSelect}
            seek={seek}
            dispatch={dispatch}
          />
        ) : category === "logo" ? (
          <LogoLibrary doc={doc} locked={locked} dispatch={dispatch} />
        ) : category === "bingkai" ? (
          <LayoutLibrary
            doc={doc}
            ctx={ctx}
            locked={locked}
            playerTime={playerTime}
            selection={selection}
            dispatch={dispatch}
          />
        ) : (
          <StyleLibrary
            clipId={clipId}
            doc={doc}
            locked={locked}
            projectStyle={projectStyle}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
          />
        )}
      </div>
    </div>
  );
}
