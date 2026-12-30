import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../../api/client";
import { uploadAsset, type AssetOut } from "../../api/system";

const BYTES_PER_MB = 1024 * 1024;

export interface AssetUploadOptions {
  type: "image" | "video";
  maxMb: number;
  tooLargeText: string;
  failedText: string;
  /** The list that shows the uploads. */
  listKey: QueryKey;
}

/** Uploads one file; `upload` gives null when it did not work and `error` says why. */
export function useAssetUpload({ type, maxMb, tooLargeText, failedText, listKey }: AssetUploadOptions) {
  const queryClient = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upload = async (file: File): Promise<AssetOut | null> => {
    if (file.size > maxMb * BYTES_PER_MB) {
      setError(tooLargeText);
      return null;
    }
    setError(null);
    setUploading(true);
    try {
      const asset = await uploadAsset(file, type);
      await queryClient.invalidateQueries({ queryKey: listKey });
      return asset;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failedText);
      return null;
    } finally {
      setUploading(false);
    }
  };

  return { uploading, error, setError, upload };
}
