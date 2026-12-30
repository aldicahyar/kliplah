import { SYSTEM_KEYS } from "../../api/system";
import { useAssetUpload } from "./useAssetUpload";

/** Adds pictures to "Unggahan saya". */
export function useImageUpload() {
  return useAssetUpload({
    type: "image",
    maxMb: 5,
    tooLargeText: "Ukuran berkas maksimal 5 MB.",
    failedText: "Gagal mengunggah gambar.",
    listKey: SYSTEM_KEYS.imageAssets,
  });
}
