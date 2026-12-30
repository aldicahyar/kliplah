import { useImageAssets } from "../../../api/system";
import type { CoverBase } from "../../cover/coverDoc";
import { useImageUpload } from "../useImageUpload";
import { CoverError } from "./CoverNotes";

export interface ImageUploadsProps {
  /** The picture in use now, if any. */
  current: CoverBase | null;
  onPick: (base: CoverBase) => void;
  /** Also when the picture in use is picked again. */
  onShow: () => void;
}

export function ImageUploads({ current, onPick, onShow }: ImageUploadsProps) {
  const { data: assets, error: listError } = useImageAssets(true);
  const { uploading, error, upload } = useImageUpload();
  const usedId = current?.kind === "asset" ? current.asset_id : null;

  const pick = (assetId: string) => {
    // Every field, as the server sends it back: a picture that looks changed after saving would be drawn twice.
    if (assetId !== usedId) onPick({ kind: "asset", asset_id: assetId, x: null, focus_y: null, zoom: 1 });
    onShow();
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
