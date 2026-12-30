import type { CoverPreview } from "../../api/cover";
import { CoverDownloadButton } from "../../components/CoverDownloadButton";
import { coverState, type CoverBase } from "../cover/coverDoc";
import type { EditAction, EditDoc } from "../doc";
import { CoverFrames } from "./cover/CoverFrames";
import { CoverFraming } from "./cover/CoverFraming";
import { CoverLook } from "./cover/CoverLook";
import { CoverError } from "./cover/CoverNotes";
import { CoverOwnImage } from "./cover/CoverOwnImage";
import { CoverTextFields } from "./cover/CoverTextFields";
import { useFreshMaterials } from "./cover/useFreshMaterials";
import { hasLogo } from "./hasLogo";
import { useSaveOnClose } from "./useSaveOnClose";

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

export function CoverLibrary({
  clipId, doc, projectStyle, sourceLabelText, updatedAt, locked, playerTime, coverPreview, onShowCover, flushNow,
  dispatch, preview, commit,
}: CoverLibraryProps) {
  const { data, isPending, isError, error } = useFreshMaterials(clipId, updatedAt);
  const { cover, pieces, aspect } = doc;
  const shared = { clipId, unreachable: isError };
  const picking = {
    current: cover?.base ?? null,
    onPick: (base: CoverBase) => dispatch({ type: "setCoverBase", base }),
    onShow: onShowCover,
  };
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
        {...picking}
        pieces={pieces}
        aspect={aspect}
        frames={data?.frames}
        playerTime={playerTime}
      />
      <CoverOwnImage {...shared} {...picking} prompt={data?.image_prompt} />
      {cover ? (
        <CoverFraming
          base={cover.base}
          place={coverPreview}
          onMove={(patch) => preview({ type: "patchCoverBase", patch })}
          onCommit={commit}
        />
      ) : null}

      <h3 className="editor-lib-subheading caps">Teks</h3>
      <CoverTextFields {...shared} {...typing} cover={cover} dispatch={dispatch} texts={data?.texts} />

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
