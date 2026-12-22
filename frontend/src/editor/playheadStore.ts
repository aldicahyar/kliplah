import { useSyncExternalStore } from "react";

export interface PlayheadStore {
  get: () => number;
  set: (t: number) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createPlayheadStore(initial = 0): PlayheadStore {
  let value = initial;
  const listeners = new Set<() => void>();

  return {
    get: () => value,
    set: (next: number) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const noopSubscribe = () => () => {};

/**
 * Subscribe a single leaf component to playback time so parent panels stay memoized.
 */
export function usePlayhead(store: PlayheadStore | undefined, fallback: number): number {
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    () => (store ? store.get() : fallback),
    () => (store ? store.get() : fallback),
  );
}
