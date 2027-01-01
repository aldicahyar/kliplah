import { useRef, useState, type ReactNode } from "react";
import type { CoverPreview } from "../../api/cover";
import { CoverDownloadButton } from "../../components/CoverDownloadButton";
import { coverState, isCardCover, withBase, type CoverBase } from "../cover/coverDoc";
import type { EditAction, EditDoc } from "../doc";
import { ClassicCropModal } from "./cover/ClassicCropModal";
import { CoverCardPanel } from "./cover/CoverCardPanel";
import { CoverFrames } from "./cover/CoverFrames";
import { CoverFraming } from "./cover/CoverFraming";
import { CoverLook } from "./cover/CoverLook";
import { CoverError } from "./cover/CoverNotes";
import { CoverOwnImage } from "./cover/CoverOwnImage";
import { CoverTextFields } from "./cover/CoverTextFields";
import { HintedSwitch } from "./cover/HintedSwitch";
import { useFreeCropDraft } from "./cover/useFreeCropDraft";
import { useFreshMaterials } from "./cover/useFreshMaterials";
import { hasLogo } from "./hasLogo";
import { useSaveOnClose } from "./useSaveOnClose";

type CoverViewMode = "klasik" | "kartu";

const COVER_MODES: ReadonlyArray<{ id: CoverViewMode; label: string }> = [
  { id: "klasik", label: "Klasik" },
  { id: "kartu", label: "Kartu" },
];

/** What the editor around the panel knows about the cover. */
export interface CoverLink {
  sourceLabelText: string;
  /** Changes with every save; the place of the candidates depends on the saved ratio. */
  updatedAt: string;
  sampleRevision: string;
  coverPreview: CoverPreview | null;
  onShowCover: () => void;
  flushNow: () => Promise<boolean>;
}

export interface CoverLibraryProps extends CoverLink {
  clipId: string;
  /** Null for a compilation. */
  projectId: string | null;
  doc: EditDoc;
  projectStyle: Record<string, unknown>;
  locked: boolean;
  playerTime: number;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

export function CoverLibrary({
  clipId, projectId, doc, projectStyle, sourceLabelText, updatedAt, sampleRevision, locked, playerTime, coverPreview,
  onShowCover, flushNow, dispatch, preview, commit,
}: CoverLibraryProps) {
  const { cover, pieces, aspect } = doc;
  const coverRef = useRef(cover);
  coverRef.current = cover;
  const [viewMode, setViewMode] = useState<CoverViewMode>(() => (isCardCover(cover) ? "kartu" : "klasik"));
  const [cardCropLocked, setCardCropLocked] = useState(false);
  const { data, isPending, isError, error } = useFreshMaterials(clipId, updatedAt);
  const classic = isCardCover(cover) ? null : cover;
  const shared = { clipId, unreachable: isError };
  const pickBase = (base: CoverBase) => {
    const current = coverRef.current;
    if (isCardCover(current)) {
      dispatch({ type: "setCover", cover: { ...withBase(null, base), first_frame: current.first_frame } });
      return;
    }
    dispatch({ type: "setCoverBase", base });
  };
  const cropDraft = useFreeCropDraft({
    clipId, current: classic?.base ?? null, pieces, playerTime, onPick: pickBase, onShow: onShowCover,
  });
  const modeSwitchLocked = cropDraft.isLocked || cardCropLocked;
  const typing = { preview, commit };
  const state = coverState(cover, pieces);
  const saveTyping = () => {
    commit();
    return flushNow();
  };
  // Saved at once: when the whole editor closes, it no longer waits for the last change.
  useSaveOnClose(() => void saveTyping());

  let modeBody: ReactNode;
  if (viewMode === "klasik") {
    modeBody = (
      <>
        {isPending ? <p className="key-footnote">Memuat bahan sampul...</p> : null}
        <CoverError text={error?.message ?? null} />
        {isCardCover(cover) ? (
          <p className="key-footnote">
            Sampul aktif saat ini masih memakai mode Kartu. Pilih frame atau unggah gambar untuk mengganti.
          </p>
        ) : null}
        <h3 className="editor-lib-subheading caps">Gambar</h3>
        <CoverFrames
          {...shared}
          current={classic?.base ?? null}
          pieces={pieces}
          aspect={aspect}
          frames={data?.frames}
          disablePlayerFrame={cropDraft.isLocked}
          playerFramePending={cropDraft.playerPending}
          playerFrameError={cropDraft.playerError}
          onUsePlayerFrame={cropDraft.openFromPlayer}
          onPick={pickBase}
          onShow={onShowCover}
        />
        <CoverOwnImage
          {...shared}
          current={classic?.base ?? null}
          disabled={cropDraft.isLocked}
          prompt={data?.image_prompt}
          onPickAsset={cropDraft.openFromAsset}
        />
        {classic ? (
          <CoverFraming
            base={classic.base}
            place={coverPreview}
            editCropDisabled={cropDraft.isLocked}
            editCropPending={cropDraft.sourcePending}
            editCropError={cropDraft.sourceError}
            onEditCrop={() => cropDraft.openFromExisting(classic.base)}
            onResetCrop={() => dispatch({ type: "patchCoverBase", patch: { crop: null } })}
            onMove={(patch) => preview({ type: "patchCoverBase", patch })}
            onCommit={commit}
          />
        ) : null}

        <h3 className="editor-lib-subheading caps">Teks</h3>
        <CoverTextFields {...shared} {...typing} cover={classic} dispatch={dispatch} texts={data?.texts} />

        {classic ? (
          <>
            <h3 className="editor-lib-subheading caps">Gaya</h3>
            <CoverLook
              cover={classic}
              locked={locked}
              coversFace={coverPreview?.text_covers_face ?? false}
              hasSourceLabel={sourceLabelText !== ""}
              hasLogo={hasLogo(doc.style, projectStyle)}
              dispatch={dispatch}
              {...typing}
            />
          </>
        ) : null}
      </>
    );
  } else if (projectId === null) {
    modeBody = <p className="key-footnote">Sampul kartu hanya bisa dipakai di klip dari satu project.</p>;
  } else {
    modeBody = (
      <>
        {cover !== null && !isCardCover(cover) ? (
          <p className="key-footnote">
            Sampul aktif saat ini masih memakai mode Klasik. Pilih preset untuk mengganti.
          </p>
        ) : null}
        <CoverCardPanel
          clipId={clipId}
          doc={doc}
          projectStyle={projectStyle}
          updatedAt={updatedAt}
          sampleRevision={sampleRevision}
          locked={locked}
          playerTime={playerTime}
          coverPreview={coverPreview}
          onShowCover={onShowCover}
          onCropLockChange={setCardCropLocked}
          flushNow={flushNow}
          dispatch={dispatch}
          preview={preview}
          commit={commit}
        />
      </>
    );
  }

  return (
    <fieldset className="cover-panel editor-lib-section" disabled={locked}>
      <h2 className="editor-lib-heading caps">Sampul</h2>
      <div className="cover-mode-switch" role="group" aria-label="Mode sampul">
        {COVER_MODES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className={`editor-btn${viewMode === id ? " is-active" : ""}`}
            aria-pressed={viewMode === id}
            disabled={modeSwitchLocked}
            onClick={() => {
              if (viewMode === id || modeSwitchLocked) return;
              commit();
              setViewMode(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {state === "needs_frame" ? (
        <p className="editor-field-error" role="status">
          Momen sampul sudah terpangkas dari klip. Pilih frame lagi.
        </p>
      ) : null}

      {modeBody}

      <ClassicCropModal cropDraft={cropDraft} classic={classic} aspect={aspect} />

      {cover !== null ? (
        <div className="cover-output-controls">
          <HintedSwitch
            label="Tempel di awal video"
            checked={cover.first_frame}
            hint="Muncul sekejap di awal video."
            onChange={(first_frame) =>
              dispatch(
                isCardCover(cover)
                  ? { type: "patchCardCover", patch: { first_frame } }
                  : { type: "patchCover", patch: { first_frame } },
              )
            }
          />
          {state === "ok" ? (
            <CoverDownloadButton clipId={clipId} className="editor-btn" beforeDownload={saveTyping} />
          ) : null}
          <button type="button" className="editor-btn" onClick={() => dispatch({ type: "setCover", cover: null })}>
            Hapus sampul
          </button>
        </div>
      ) : null}
    </fieldset>
  );
}
