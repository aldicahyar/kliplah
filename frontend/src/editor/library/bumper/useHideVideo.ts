import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { hideAsset, SYSTEM_KEYS, type AssetOut } from "../../../api/system";
import { useNotice } from "../../../components/notice/NoticeProvider";

/** Takes a video out of the list at once; the server only hears of it when the chance to undo is over. */
export function useHideVideo() {
  const queryClient = useQueryClient();
  const { pushNotice } = useNotice();
  const [error, setError] = useState<string | null>(null);

  const mark = (id: string, hidden: boolean) =>
    queryClient.setQueryData<AssetOut[]>(SYSTEM_KEYS.videoAssets, (assets) =>
      assets?.map((asset) => (asset.id === id ? { ...asset, hidden } : asset)));
  const finish = async (id: string) => {
    try {
      await hideAsset(id);
      mark(id, true); // the list may have been read again in the meantime
    } catch (err) {
      mark(id, false);
      setError(err instanceof Error ? err.message : "Video gagal disembunyikan.");
    }
  };
  const hide = (asset: AssetOut) => {
    setError(null);
    mark(asset.id, true);
    pushNotice({
      message: `Video "${asset.name || asset.id}" disembunyikan.`,
      action: { label: "Urungkan", onClick: () => mark(asset.id, false) },
      onEnd: (reason) => {
        if (reason !== "action") void finish(asset.id);
      },
    });
  };
  return { hide, error };
}
