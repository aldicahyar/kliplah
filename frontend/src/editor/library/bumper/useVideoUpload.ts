import { SYSTEM_KEYS } from "../../../api/system";
import { useAssetUpload } from "../useAssetUpload";

/** Same as MAX_UPLOAD_MB in backend/app/services/video_assets.py, which checks it again. */
const MAX_VIDEO_MB = 100;

export function useVideoUpload() {
  return useAssetUpload({
    type: "video",
    maxMb: MAX_VIDEO_MB,
    tooLargeText: `Ukuran video maksimal ${MAX_VIDEO_MB} MB.`,
    failedText: "Gagal mengunggah video.",
    listKey: SYSTEM_KEYS.videoAssets,
  });
}
