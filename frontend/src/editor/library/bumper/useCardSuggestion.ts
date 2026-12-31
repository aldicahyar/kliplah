import { useCallback, useEffect, useRef, useState } from "react";
import { randomCard, savedBumperFor, suggestCard } from "../../../api/bumper";
import {
  tidiedBumper, type BumperPosition, type BumperSpec, type CardBumper, type PresetId,
} from "../../bumper/bumperDoc";
import { deepEqual, type EditAction } from "../../doc";

/** Where the new intro or outro comes from. */
export type SuggestionSource = { kind: "preset"; preset: PresetId } | { kind: "saved"; id: string } | { kind: "random" };

export interface CardSuggestionArgs {
  clipId: string;
  position: BumperPosition;
  bumper: BumperSpec | null;
  locked: boolean;
  dispatch: (action: EditAction) => void;
  /** The new one is in. */
  onDone: () => void;
  /** Restricts suggested and random cards to frames from this clip. */
  inClipOnly?: boolean;
  /** Replaces the default `setBumper` dispatch for suggested cards when supplied. */
  onApply?: (card: CardBumper) => void;
}

interface SuggestionState {
  /** What was asked for last, also after it has been answered. */
  asked: SuggestionSource["kind"] | null;
  pending: boolean;
  error: string | null;
}

export interface CardSuggestion extends SuggestionState {
  /** How many were put in; a picture that was asked for before the last one is not for it. */
  made: number;
  suggest: (source: SuggestionSource) => Promise<void>;
  /** Forgets the question; nothing changes. */
  cancel: () => void;
  /** For a picture: while a card is being made, it waits, and it is only used when that fails. */
  putPicture: (action: EditAction) => void;
}

const CHANGED = "Kartu berubah saat preset disiapkan. Pilih presetnya lagi.";
const LOCKED = "Klip sedang dikunci. Pilih presetnya lagi nanti.";
const IDLE: SuggestionState = { asked: null, pending: false, error: null };

function ask(
  clipId: string,
  position: BumperPosition,
  source: SuggestionSource,
  current: CardBumper | null,
  signal: AbortSignal,
  inClipOnly?: boolean,
): Promise<BumperSpec> {
  if (source.kind === "preset") return suggestCard(clipId, position, source.preset, current, signal, inClipOnly);
  if (source.kind === "random") return randomCard(clipId, position, current, signal, inClipOnly);
  return savedBumperFor(clipId, position, source.id, signal);
}

/** Asks the server for a complete bumper; it is only used when nothing else happened in the meantime. */
export function useCardSuggestion({
  clipId, position, bumper, locked, dispatch, onDone, inClipOnly, onApply,
}: CardSuggestionArgs): CardSuggestion {
  const [state, setState] = useState(IDLE);
  const [made, setMade] = useState(0);
  const latestRef = useRef({ bumper, locked, dispatch, onDone, onApply });
  latestRef.current = { bumper, locked, dispatch, onDone, onApply };
  const newestRef = useRef<AbortController | null>(null);
  const pendingRef = useRef(false);
  const waitingRef = useRef<EditAction | null>(null);
  useEffect(() => () => newestRef.current?.abort(), []);

  const settle = useCallback((next: SuggestionState, isMade: boolean) => {
    pendingRef.current = false;
    setState(next);
    if (!isMade && waitingRef.current) latestRef.current.dispatch(waitingRef.current);
    waitingRef.current = null;
  }, []);

  const suggest = useCallback(async (source: SuggestionSource) => {
    newestRef.current?.abort();
    const question = new AbortController();
    newestRef.current = question;
    const before = latestRef.current.bumper;
    const keep = (error: string) => settle({ asked: source.kind, pending: false, error }, false);
    pendingRef.current = true;
    setState({ asked: source.kind, pending: true, error: null });
    try {
      const next = await ask(
        clipId, position, source, before?.kind === "kartu" ? before : null, question.signal, inClipOnly,
      );
      if (question.signal.aborted) return;
      const latest = latestRef.current;
      if (latest.locked) return keep(LOCKED);
      // Undone or replaced while the server was busy.
      if (!deepEqual(tidiedBumper(before), tidiedBumper(latest.bumper))) return keep(CHANGED);
      settle(IDLE, true);
      setMade((n) => n + 1);
      // A saved one may be in the clip already; Undo would then have a step that changes nothing.
      if (!deepEqual(next, latest.bumper)) {
        if (next.kind === "kartu" && latest.onApply) latest.onApply(next);
        else latest.dispatch({ type: "setBumper", position, bumper: next });
      }
      latest.onDone();
    } catch (err) {
      if (question.signal.aborted) return;
      keep(err instanceof Error ? err.message : "Kartu gagal disiapkan.");
    }
  }, [clipId, position, inClipOnly, settle]);

  const cancel = useCallback(() => {
    newestRef.current?.abort();
    waitingRef.current = null;
    settle(IDLE, false);
  }, [settle]);
  const putPicture = useCallback((action: EditAction) => {
    if (pendingRef.current) waitingRef.current = action;
    else latestRef.current.dispatch(action);
  }, []);
  return { ...state, made, suggest, cancel, putPicture };
}
