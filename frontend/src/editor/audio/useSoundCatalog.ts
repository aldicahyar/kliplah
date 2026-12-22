import { useCallback, useMemo } from "react";
import { useAudioAssets, useBuiltinSfx } from "../../api/system";
import type { SoundCatalog, SoundInfo } from "./soundCatalog";

/**
 * Loads builtin SFX and uploaded music/SFX (including hidden items so existing clips still resolve).
 * Memoized so consumers wrapped in `React.memo` do not re-render on playback ticks.
 */
export function useSoundCatalog(): SoundCatalog {
  const builtinQuery = useBuiltinSfx(true);
  const musicQuery = useAudioAssets("music", true, true);
  const sfxQuery = useAudioAssets("sfx", true, true);

  const refetchBuiltin = builtinQuery.refetch;
  const refetchMusic = musicQuery.refetch;
  const refetchSfx = sfxQuery.refetch;

  const retry = useCallback(() => {
    void refetchBuiltin();
    void refetchMusic();
    void refetchSfx();
  }, [refetchBuiltin, refetchMusic, refetchSfx]);

  const status: SoundCatalog["status"] =
    builtinQuery.isError || musicQuery.isError || sfxQuery.isError
      ? "error"
      : builtinQuery.isLoading || musicQuery.isLoading || sfxQuery.isLoading
        ? "loading"
        : "ready";

  const list = useMemo<SoundInfo[]>(() => {
    const out: SoundInfo[] = [];
    for (const s of builtinQuery.data ?? []) {
      out.push({
        key: `builtin:${s.id}`,
        source: "builtin",
        id: s.id,
        kind: "sfx",
        name: s.label,
        duration: s.duration_sec,
        url: s.file_url,
        hidden: false,
      });
    }
    for (const a of musicQuery.data ?? []) {
      out.push({
        key: `asset:${a.id}`,
        source: "asset",
        id: a.id,
        kind: "music",
        name: a.name || a.id,
        duration: a.duration_sec ?? 0,
        url: a.url,
        hidden: Boolean(a.hidden),
      });
    }
    for (const a of sfxQuery.data ?? []) {
      out.push({
        key: `asset:${a.id}`,
        source: "asset",
        id: a.id,
        kind: "sfx",
        name: a.name || a.id,
        duration: a.duration_sec ?? 0,
        url: a.url,
        hidden: Boolean(a.hidden),
      });
    }
    return out;
  }, [builtinQuery.data, musicQuery.data, sfxQuery.data]);

  const byKey = useMemo(() => {
    const map = new Map<string, SoundInfo>();
    for (const item of list) {
      map.set(item.key, item);
    }
    return map;
  }, [list]);

  const find = useCallback((key: string) => byKey.get(key) ?? null, [byKey]);

  return useMemo<SoundCatalog>(
    () => ({ status, list, find, retry }),
    [status, list, find, retry],
  );
}
