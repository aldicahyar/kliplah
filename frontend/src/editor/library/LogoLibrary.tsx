import { useState } from "react";
import { ApiError } from "../../api/client";
import { uploadAsset } from "../../api/system";
import type { EditAction, EditDoc } from "../doc";

export interface LogoLibraryProps {
  doc: EditDoc;
  locked: boolean;
  dispatch: (action: EditAction) => void;
}

const MAX_LOGO_BYTES = 5 * 1024 * 1024;

export function LogoLibrary({ doc, locked, dispatch }: LogoLibraryProps) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rawLogo = doc.style.logo as Record<string, unknown> | null | undefined;
  const hasLogo = Boolean(
    rawLogo && typeof rawLogo === "object" && typeof rawLogo.asset_id === "string" && rawLogo.asset_id,
  );
  const enabled = rawLogo?.enabled !== false;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || locked) return;
    if (file.size > MAX_LOGO_BYTES) {
      setError("Ukuran berkas maksimal 5 MB.");
      return;
    }
    setError(null);
    setUploading(true);
    try {
      const asset = await uploadAsset(file);
      dispatch({
        type: "setLogo",
        logo: {
          enabled: true,
          asset_id: asset.id,
          anchor: typeof rawLogo?.anchor === "string" ? rawLogo.anchor : "top-right",
          size: typeof rawLogo?.size === "number" ? rawLogo.size : 160,
          opacity: typeof rawLogo?.opacity === "number" ? rawLogo.opacity : 0.9,
        },
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Gagal mengunggah berkas logo.");
    } finally {
      setUploading(false);
    }
  };

  const fileLabel = hasLogo ? "Ganti berkas" : "Pilih berkas";

  return (
    <div className="editor-lib-section">
      <h2 className="editor-lib-heading caps">Logo</h2>
      <div className="editor-lib-actions">
        <label className={`editor-btn${locked || uploading ? " is-disabled" : ""}`}>
          <span>{uploading ? "Mengunggah..." : fileLabel}</span>
          <input
            type="file"
            aria-label={fileLabel}
            className="sr-only"
            accept="image/png,image/jpeg,image/webp"
            disabled={locked || uploading}
            onChange={(e) => void handleFileChange(e)}
          />
        </label>
        {hasLogo ? (
          <button
            type="button"
            className="editor-btn"
            disabled={locked}
            onClick={() => dispatch({ type: "setLogo", logo: null })}
          >
            Hapus logo
          </button>
        ) : null}
      </div>

      {hasLogo && rawLogo ? (
        <label className="editor-check-row">
          <input
            type="checkbox"
            checked={enabled}
            disabled={locked}
            onChange={(e) =>
              dispatch({
                type: "setLogo",
                logo: { ...rawLogo, enabled: e.target.checked },
              })
            }
          />
          <span>Tampilkan logo</span>
        </label>
      ) : (
        <p className="key-footnote">Unggah PNG, JPG, atau WEBP (maksimal 5 MB).</p>
      )}

      {error ? (
        <p className="editor-field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
