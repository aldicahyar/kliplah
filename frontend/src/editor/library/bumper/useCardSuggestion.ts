import { useCallback, useEffect, useRef, useState } from "react";
import { suggestCard } from "../../../api/bumper";
import { tidiedBumper, type BumperPosition, type BumperSpec, type PresetId } from "../../bumper/bumperDoc";
import { deepEqual, type EditAction } from "../../doc";

export interface CardSuggestionArgs {
  clipId: string;
  position: BumperPosition;
  bumper: BumperSpec | null;
  locked: boolean;
  dispatch: (action: EditAction) => void;
  /** The new card is in. */
  onDone: () => void;
  /** There is no new card; the old one stays. */
  onKept: () => void;
}

export interface CardSuggestion {
  /** The design a card is being made for. */
  pending: PresetId | null;
  error: string | null;
  suggest: (preset: PresetId) => Promise<void>;
  /** Right now, also for a caller that was made before the question was asked. */
  isPending: () => boolean;
}

const CHANGED = "Kartu berubah saat preset disiapkan. Pilih presetnya lagi.";
const LOCKED = "Klip sedang dikunci. Pilih presetnya lagi nanti.";
const IDLE = { pending: null, error: null };

/** Asks the server for a complete card; it is only used when nothing else happened in the meantime. */
export function useCardSuggestion({
  clipId, position, bumper, locked, dispatch, onDone, onKept,
}: CardSuggestionArgs): CardSuggestion {
  const [state, setState] = useState<Pick<CardSuggestion, "pending" | "error">>(IDLE);
  const latestRef = useRef({ bumper, locked, dispatch, onDone, onKept });
  latestRef.current = { bumper, locked, dispatch, onDone, onKept };
  const newestRef = useRef<AbortController | null>(null);
  const pendingRef = useRef(false);
  useEffect(() => () => newestRef.current?.abort(), []);

  const keep = useCallback((why: string) => {
    pendingRef.current = false;
    setState({ pending: null, error: why });
    latestRef.current.onKept();
  }, []);

  const suggest = useCallback(async (preset: PresetId) => {
    newestRef.current?.abort();
    const question = new AbortController();
    newestRef.current = question;
    const before = latestRef.current.bumper;
    pendingRef.current = true;
    setState({ pending: preset, error: null });
    try {
      const card = await suggestCard(clipId, position, preset, before?.kind === "kartu" ? before : null, question.signal);
      if (question.signal.aborted) return;
      const latest = latestRef.current;
      if (latest.locked) return keep(LOCKED);
      // Undone or replaced while the server was busy.
      if (!deepEqual(tidiedBumper(before), tidiedBumper(latest.bumper))) return keep(CHANGED);
      pendingRef.current = false;
      setState(IDLE);
      latest.dispatch({ type: "setBumper", position, bumper: card });
      latest.onDone();
    } catch (err) {
      if (question.signal.aborted) return;
      keep(err instanceof Error ? err.message : "Kartu gagal disiapkan.");
    }
  }, [clipId, position, keep]);
  const isPending = useCallback(() => pendingRef.current, []);
  return { ...state, suggest, isPending };
}
