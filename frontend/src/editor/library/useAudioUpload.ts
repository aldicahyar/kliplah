import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { ApiError } from "../../api/client";
import { SYSTEM_KEYS, uploadAsset } from "../../api/system";
import { AUDIO_MIX_TABLE } from "../audio/clipAudio";
import { useNotice } from "../../components/notice/NoticeProvider";

const BYTES_PER_MB = 1024 * 1024;
const MAX_UPLOAD_BYTES = AUDIO_MIX_TABLE.upload.max_mb * BYTES_PER_MB;

export interface AudioUploadFailure {
  name: string;
  message: string;
}

export interface AudioUploadState {
  upload: (files: File[]) => Promise<void>;
  progress: { done: number; total: number } | null;
  failures: AudioUploadFailure[];
}

export function useAudioUpload(kind: "music" | "sfx"): AudioUploadState {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const { pushNotice } = useNotice();
  const [failures, setFailures] = useState<AudioUploadFailure[]>([]);

  const upload = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      const total = files.length;
      let okCount = 0;
      const nextFailures: AudioUploadFailure[] = [];
      setFailures([]);

      for (let i = 0; i < total; i += 1) {
        const file = files[i];
        setProgress({ done: i + 1, total });
        if (file.size > MAX_UPLOAD_BYTES) {
          nextFailures.push({ name: file.name, message: "Ukuran berkas maksimal 100 MB." });
          continue;
        }
        try {
          await uploadAsset(file, kind);
          okCount += 1;
        } catch (err) {
          const message =
            err instanceof ApiError
              ? err.message
              : err instanceof Error
                ? err.message
                : "Gagal mengunggah audio.";
          nextFailures.push({ name: file.name, message });
        }
      }

      setProgress(null);
      setFailures(nextFailures);
      if (okCount > 0) {
        pushNotice({ message: `${okCount} berkas ditambahkan.` });
        await queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.audioAssets(kind, true) });
      }
    },
    [kind, pushNotice, queryClient],
  );

  return { upload, progress, failures };
}
