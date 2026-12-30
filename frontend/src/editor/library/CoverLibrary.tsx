import { useEffect, useRef } from "react";
import { useCoverMaterials, type CoverPreview } from "../../api/cover";
import { CoverDownloadButton } from "../../components/CoverDownloadButton";
import { isRecord } from "../../lib/overlayEdit";
import { coverState } from "../cover/coverDoc";
import type { EditAction, EditDoc } from "../doc";
import { CoverFrames } from "./cover/CoverFrames";
import { CoverFraming } from "./cover/CoverFraming";
import { CoverLook } from "./cover/CoverLook";
import { CoverError } from "./cover/CoverNotes";
import { CoverOwnImage } from "./cover/CoverOwnImage";
import { CoverTextFields } from "./cover/CoverTextFields";

/** What the editor around the panel knows about the cover. */
export interface CoverLink {
  sourceLabelText: string;
  /** Changes with every save; the place of the candidates depends on the saved ratio. */
  updatedAt: string;
  coverPreview: CoverPreview | null;
  onShowCover: () => void;
  flushNow: () => Promise<boolean>;
}

export interface CoverLibraryProps extends CoverLink {
  clipId: string;
  doc: EditDoc;
  projectStyle: Record<string, unknown>;
  locked: boolean;
  playerTime: number;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

function hasLogo(style: Record<string, unknown>, projectStyle: Record<string, unknown>): boolean {
  const { logo } = { ...projectStyle, ...style };
  return isRecord(logo) && Boolean(logo.asset_id);
}

/** Materials of the clip, asked for again after every save. */
function useFreshMaterials(clipId: string, updatedAt: string) {
  const query = useCoverMaterials(clipId, true);
  const { refetch } = query;
  const askedForRef = useRef(updatedAt);
  useEffect(() => {
    if (askedForRef.current === updatedAt) return;
    askedForRef.current = updatedAt;
    void refetch();
  }, [updatedAt, refetch]);
  return query;
}

/** What was typed is kept when the panel closes before the field was left. */
function useSaveOnClose(save: () => void) {
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => saveRef.current(), []);
}

export function CoverLibrary({
  clipId, doc, projectStyle, sourceLabelText, updatedAt, locked, playerTime, coverPreview, onShowCover, flushNow,
  dispatch, preview, commit,
}: CoverLibraryProps) {
  const { data, isPending, isError, error } = useFreshMaterials(clipId, updatedAt);
  const { cover, pieces, aspect } = doc;
  const shared = { clipId, cover, unreachable: isError, dispatch };
  const typing = { preview, commit };
  const state = coverState(cover, pieces);
  const saveTyping = () => {
    commit();
    return flushNow();
  };
  // Saved at once: when the whole editor closes, it no longer waits for the last change.
  useSaveOnClose(() => void saveTyping());

  return (
    <fieldset className="cover-panel editor-lib-section" disabled={locked}>
      <h2 className="editor-lib-heading caps">Sampul</h2>
      {isPending ? <p className="key-footnote">Memuat bahan sampul...</p> : null}
      <CoverError text={error?.message ?? null} />
      {state === "needs_frame" ? (
        <p className="editor-field-error" role="status">
          Momen sampul sudah terpangkas dari klip. Pilih frame lagi.
        </p>
      ) : null}

      <h3 className="editor-lib-subheading caps">Gambar</h3>
      <CoverFrames
        {...shared}
        pieces={pieces}
        aspect={aspect}
        frames={data?.frames}
        playerTime={playerTime}
        onShowCover={onShowCover}
      />
      <CoverOwnImage {...shared} prompt={data?.image_prompt} onShowCover={onShowCover} />
      {cover ? <CoverFraming base={cover.base} coverPreview={coverPreview} {...typing} /> : null}

      <h3 className="editor-lib-subheading caps">Teks</h3>
      <CoverTextFields {...shared} {...typing} texts={data?.texts} />

      {cover ? (
        <>
          <h3 className="editor-lib-subheading caps">Gaya</h3>
          <CoverLook
            cover={cover}
            locked={locked}
            coversFace={coverPreview?.text_covers_face ?? false}
            hasSourceLabel={sourceLabelText !== ""}
            hasLogo={hasLogo(doc.style, projectStyle)}
            dispatch={dispatch}
            {...typing}
          />
          {state === "ok" ? (
            <CoverDownloadButton clipId={clipId} className="editor-btn" beforeDownload={saveTyping} />
          ) : null}
          <button type="button" className="editor-btn" onClick={() => dispatch({ type: "setCover", cover: null })}>
            Hapus sampul
          </button>
        </>
      ) : null}
    </fieldset>
  );
}
