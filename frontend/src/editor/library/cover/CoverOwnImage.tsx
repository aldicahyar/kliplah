import { useId, useState } from "react";
import type { CoverMaterials } from "../../../api/cover";
import { useImageAssets } from "../../../api/system";
import { useNotice } from "../../../components/notice/NoticeProvider";
import type { CoverSpec } from "../../cover/coverDoc";
import type { EditAction } from "../../doc";
import { useImageUpload } from "../useImageUpload";
import { AI_WRITING, WRITING_STOPPED } from "./coverTexts";
import { CoverError, CoverStatus } from "./CoverNotes";
import { useCoverTask } from "./useCoverTask";

export interface CoverOwnImageProps {
  clipId: string;
  cover: CoverSpec | null;
  prompt: CoverMaterials["image_prompt"] | undefined;
  unreachable: boolean;
  dispatch: (action: EditAction) => void;
  onShowCover: () => void;
}

type UploadsProps = Pick<CoverOwnImageProps, "cover" | "dispatch" | "onShowCover">;

function Uploads({ cover, dispatch, onShowCover }: UploadsProps) {
  const { data: assets, error: listError } = useImageAssets(true);
  const { uploading, error, upload } = useImageUpload();
  const usedId = cover?.base.kind === "asset" ? cover.base.asset_id : null;

  const pick = (assetId: string) => {
    // Every field, as the server sends it back: a cover that looks changed after saving would be drawn twice.
    const base = { kind: "asset", asset_id: assetId, x: null, focus_y: null, zoom: 1 } as const;
    if (assetId !== usedId) dispatch({ type: "setCoverBase", base });
    onShowCover();
  };
  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const asset = await upload(file);
    if (asset) pick(asset.id);
  };

  return (
    <>
      <label className={`editor-btn cover-upload${uploading ? " is-disabled" : ""}`}>
        <span>{uploading ? "Mengunggah..." : "Unggah gambar"}</span>
        <input
          type="file"
          aria-label="Unggah gambar"
          className="sr-only"
          accept="image/png,image/jpeg,image/webp"
          disabled={uploading}
          onChange={(e) => void handleFile(e)}
        />
      </label>
      <p className="key-footnote">PNG, JPG, atau WEBP (maksimal 5 MB).</p>
      <CoverError text={error ?? listError?.message ?? null} />
      <h4 className="editor-lib-subheading caps">Unggahan saya</h4>
      {assets?.length === 0 ? <p className="key-footnote">Belum ada gambar.</p> : null}
      <div className="cover-tiles">
        {assets?.map((asset) => (
          <button
            key={asset.id}
            type="button"
            className="cover-tile is-own"
            aria-label={asset.name || asset.id}
            aria-pressed={asset.id === usedId}
            onClick={() => pick(asset.id)}
          >
            <img src={asset.url} alt="" loading="lazy" draggable={false} />
          </button>
        ))}
      </div>
    </>
  );
}

function PromptText({ text }: { text: string }) {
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
        <span>Prompt gambar</span>
        <textarea className="cover-prompt" rows={5} readOnly value={text} />
      </label>
      <button type="button" className="editor-btn" onClick={() => void copy()}>
        Salin
      </button>
      <CoverError text={error} />
      <p className="key-footnote">Tempel di layanan gambar pilihan Anda, lalu unggah hasilnya di sini.</p>
    </>
  );
}

/** Pictures of the user, and a prompt for making one elsewhere; closed until it is asked for. */
export function CoverOwnImage({ clipId, cover, prompt, unreachable, dispatch, onShowCover }: CoverOwnImageProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const writing = useCoverTask({ clipId, job: "image-prompt", part: prompt, unreachable, stoppedText: WRITING_STOPPED });
  return (
    <>
      <button
        type="button"
        className="editor-btn"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((was) => !was)}
      >
        Pakai gambar sendiri
      </button>
      <div id={bodyId} className="cover-own" hidden={!open}>
        {open ? (
          <>
            <Uploads cover={cover} dispatch={dispatch} onShowCover={onShowCover} />
            <button type="button" className="editor-btn" disabled={writing.running} onClick={writing.start}>
              Buat prompt sampul
            </button>
            <CoverStatus text={writing.running ? AI_WRITING : null} />
            <CoverError text={writing.error} />
            {prompt?.text ? <PromptText text={prompt.text} /> : null}
          </>
        ) : null}
      </div>
    </>
  );
}
