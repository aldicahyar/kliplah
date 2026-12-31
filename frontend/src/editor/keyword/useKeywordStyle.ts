import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { suggestKeywords } from "../../api/keywords";
import { useNotice } from "../../components/notice/NoticeProvider";
import { deepEqual, reduceDoc, type DocContext, type EditAction, type EditDoc } from "../doc";
import { hasLineMarks, isKeywordStyle, keywordTexts, type AskedSuggestion, type StyleAction } from "./keywordDoc";

/** The rules answer in well under a second; a style must never seem stuck because of them. */
export const SUGGEST_TIMEOUT_MS = 2000;
const SUGGEST_FAILED =
  "Kata kunci belum bisa ditandai otomatis. Klik kata di daftar subtitel, atau coba Tandai otomatis.";
const TITLE_SUGGEST_FAILED = "Kata judul belum bisa ditandai otomatis. Klik sendiri katanya, atau coba lagi.";
const BLOCKED = "Gaya belum diterapkan karena klip sedang dipangkas atau dirender. Pilih lagi sesudah selesai.";
const NOTHING_FOUND = "Tidak ada kata yang cocok. Klik sendiri kata di daftar subtitel.";
const NOTHING_FOUND_IN_TITLE = "Tidak ada kata yang cocok. Klik sendiri kata di judul.";

type SuggestScope = "all" | "hook";

export interface KeywordStyleControls {
  /** Applies a style; one that marks keywords gets its first marks in the same undo step.
   * `onApplied` runs once the style is on the clip. */
  applyStyle: (action: StyleAction, onApplied?: () => void) => void;
  /** Marks what has no marks yet: the whole clip, or only the title. */
  suggestNow: (scope: SuggestScope) => void;
  busy: boolean;
}

interface KeywordStyleParams {
  clipId: string;
  /** Always the document on screen. */
  docRef: RefObject<EditDoc | null>;
  ctx: DocContext;
  /** The clip takes no changes now, because it is being trimmed or rendered. */
  blocked: boolean;
  dispatch: (action: EditAction) => void;
}

interface Request {
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  /** The style that waits for its marks, if there is one. */
  style: StyleAction | null;
}

/** Marks words by the rules. Only the last request counts; leaving the editor keeps its style, without marks. */
export function useKeywordStyle({ clipId, docRef, ctx, blocked, dispatch }: KeywordStyleParams): KeywordStyleControls {
  const [busy, setBusy] = useState(false);
  const { pushNotice } = useNotice();
  const requestRef = useRef<Request | null>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  const cancel = useCallback(() => {
    const request = requestRef.current;
    if (!request) return;
    requestRef.current = null;
    clearTimeout(request.timer);
    request.controller.abort();
  }, []);

  // A layout effect ends before the effect of the document that sends the last changes to the server.
  useLayoutEffect(
    () => () => {
      const style = requestRef.current?.style;
      cancel();
      if (style) dispatch(style);
    },
    [cancel, dispatch, clipId],
  );

  /** Calls `onDone` once, with null when there is no answer in time, unless something newer took over. */
  const ask = useCallback(
    (doc: EditDoc, style: StyleAction | null, onDone: (suggestion: AskedSuggestion | null) => void) => {
      cancel();
      const controller = new AbortController();
      const finish = (suggestion: AskedSuggestion | null) => {
        if (requestRef.current?.controller !== controller) return;
        cancel();
        setBusy(false);
        onDone(suggestion);
      };
      requestRef.current = { controller, timer: setTimeout(() => finish(null), SUGGEST_TIMEOUT_MS), style };
      setBusy(true);
      suggestKeywords(clipId, keywordTexts(doc, ctxRef.current), controller.signal).then(
        (suggestion) => finish({ ...suggestion, hook_text: doc.hook_text }),
        () => finish(null),
      );
    },
    [cancel, clipId],
  );

  const applyStyle = useCallback(
    (action: StyleAction, onApplied?: () => void) => {
      cancel();
      setBusy(false);
      const doc = docRef.current;
      if (!doc) return;
      const styled = reduceDoc(doc, action, ctxRef.current);
      if (!isKeywordStyle(styled.style) || hasLineMarks(styled)) {
        dispatch(action);
        onApplied?.();
        return;
      }
      ask(styled, action, (suggestion) => {
        // Whatever changed the style meanwhile is newer than this choice.
        if (!deepEqual(docRef.current?.style, doc.style)) return;
        if (blockedRef.current) {
          pushNotice({ message: BLOCKED });
          return;
        }
        dispatch({ type: "suggestKeywords", style: action, suggestion, scope: "all" });
        onApplied?.();
        if (!suggestion) pushNotice({ message: SUGGEST_FAILED });
      });
    },
    [ask, cancel, dispatch, docRef, pushNotice],
  );

  const suggestNow = useCallback(
    (scope: SuggestScope) => {
      // A style that is still waiting for its marks must not get lost.
      if (!docRef.current || requestRef.current) return;
      const isTitle = scope === "hook";
      ask(docRef.current, null, (suggestion) => {
        if (!suggestion) {
          pushNotice({ message: isTitle ? TITLE_SUGGEST_FAILED : SUGGEST_FAILED });
          return;
        }
        const foundInLines = !isTitle && suggestion.lines.some((line) => line.marks.length > 0);
        if (!foundInLines && suggestion.hook_marks.length === 0) {
          pushNotice({ message: isTitle ? NOTHING_FOUND_IN_TITLE : NOTHING_FOUND });
          return;
        }
        dispatch({ type: "suggestKeywords", style: null, suggestion, scope });
      });
    },
    [ask, dispatch, docRef, pushNotice],
  );

  return useMemo(() => ({ applyStyle, suggestNow, busy }), [applyStyle, suggestNow, busy]);
}
