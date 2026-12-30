import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../../api/client";
import { SYSTEM_KEYS, uploadAsset, type AssetOut } from "../../api/system";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Adds pictures to "Unggahan saya"; `upload` gives null when it did not work and `error` says why. */
export function useImageUpload() {
  const queryClient = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upload = async (file: File): Promise<AssetOut | null> => {
    if (file.size > MAX_IMAGE_BYTES) {
      setError("Ukuran berkas maksimal 5 MB.");
      return null;
    }
    setError(null);
    setUploading(true);
    try {
      const asset = await uploadAsset(file, "image");
      await queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.imageAssets });
      return asset;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Gagal mengunggah gambar.");
      return null;
    } finally {
      setUploading(false);
    }
  };

  return { uploading, error, setError, upload };
}
