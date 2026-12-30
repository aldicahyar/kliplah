import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlayerPrefs } from "../../lib/playerPrefs";
import type { SoundInfo } from "./soundCatalog";

export interface SoundAudition {
  playingKey: string | null;
  toggle: (sound: SoundInfo) => void;
}

/** For who runs the audition; the lists only need to start and stop a sound of their own. */
export interface SoundAuditionControl extends SoundAudition {
  stop: () => void;
}

export interface UseSoundAuditionOptions {
  prefs: PlayerPrefs;
  clipPlaying: boolean;
  pauseClip: () => void;
}

/**
 * Single-instance HTMLAudio previewer for library/panel sound audition.
 * Return identity only changes when `playingKey` changes; the functions stay the same.
 */
export function useSoundAudition({
  prefs,
  clipPlaying,
  pauseClip,
}: UseSoundAuditionOptions): SoundAuditionControl {
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playingKeyRef = useRef<string | null>(null);
  playingKeyRef.current = playingKey;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const pauseClipRef = useRef(pauseClip);
  pauseClipRef.current = pauseClip;

  const stop = useCallback(() => {
    const el = audioRef.current;
    if (el) {
      try {
        el.pause();
        el.currentTime = 0;
      } catch {
        // Ignore pause errors in jsdom.
      }
    }
    setPlayingKey(null);
  }, []);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = prefs.muted ? 0 : Math.max(0, Math.min(1, prefs.volume));
  }, [prefs.muted, prefs.volume]);

  useEffect(() => {
    if (clipPlaying && playingKeyRef.current !== null) {
      stop();
    }
  }, [clipPlaying, stop]);

  useEffect(() => {
    return () => {
      const el = audioRef.current;
      if (el) {
        try {
          el.pause();
        } catch {
          // Best-effort cleanup on unmount.
        }
      }
    };
  }, []);

  const toggle = useCallback(
    (sound: SoundInfo) => {
      if (playingKeyRef.current === sound.key) {
        stop();
        return;
      }
      pauseClipRef.current();
      let el = audioRef.current;
      if (!el) {
        el = new Audio();
        el.addEventListener("ended", () => setPlayingKey(null));
        el.addEventListener("error", () => setPlayingKey(null));
        audioRef.current = el;
      } else {
        try {
          el.pause();
        } catch {
          // Ignore pause error before switching src.
        }
      }
      const p = prefsRef.current;
      el.volume = p.muted ? 0 : Math.max(0, Math.min(1, p.volume));
      el.src = sound.url;
      el.currentTime = 0;
      setPlayingKey(sound.key);
      void el.play?.()?.catch(() => {
        setPlayingKey(null);
      });
    },
    [stop],
  );

  return useMemo<SoundAuditionControl>(() => ({ playingKey, toggle, stop }), [playingKey, toggle, stop]);
}
