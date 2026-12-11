import type { EditDoc } from "./doc";

export const HISTORY_LIMIT = 200;

export interface History {
  past: EditDoc[];
  future: EditDoc[];
}

export function emptyHistory(): History {
  return { past: [], future: [] };
}

export function pushHistory(h: History, before: EditDoc): History {
  const nextPast =
    h.past.length >= HISTORY_LIMIT
      ? [...h.past.slice(h.past.length - HISTORY_LIMIT + 1), before]
      : [...h.past, before];
  return { past: nextPast, future: [] };
}

export function undoHistory(
  h: History,
  current: EditDoc,
): { history: History; doc: EditDoc } | null {
  if (h.past.length === 0) return null;
  const doc = h.past[h.past.length - 1];
  return {
    doc,
    history: {
      past: h.past.slice(0, -1),
      future: [current, ...h.future],
    },
  };
}

export function redoHistory(
  h: History,
  current: EditDoc,
): { history: History; doc: EditDoc } | null {
  if (h.future.length === 0) return null;
  const doc = h.future[0];
  return {
    doc,
    history: {
      past: [...h.past, current],
      future: h.future.slice(1),
    },
  };
}
