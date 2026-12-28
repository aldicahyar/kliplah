import { useEffect, useRef } from "react";
import type { NoticeId } from "../components/notice/notice";
import { useOwnedNotice } from "./useOwnedNotice";
import type { LastDecision } from "./useReviewUndo";

export interface UseReviewNoticeInput {
  last: LastDecision | null;
  onUndo: () => void;
  onExpire: (decision: LastDecision) => void;
}

/** Shows the last review decision in the capsule; the capsule's lifetime is the undo chance. */
export function useReviewNotice({ last, onUndo, onExpire }: UseReviewNoticeInput): void {
  const { pushNotice, dismissNotice } = useOwnedNotice();
  const noticeIdRef = useRef<NoticeId | null>(null);
  // The capsule outlives the render that pushed it, so it always calls the newest callbacks.
  const undoRef = useRef(onUndo);
  undoRef.current = onUndo;
  const expireRef = useRef(onExpire);
  expireRef.current = onExpire;

  useEffect(() => {
    if (!last) {
      if (noticeIdRef.current !== null) dismissNotice(noticeIdRef.current);
      noticeIdRef.current = null;
      return;
    }
    noticeIdRef.current = pushNotice({
      message: last.message,
      action: { label: "Urungkan (Z)", onClick: () => undoRef.current() },
      onEnd: (reason) => {
        if (reason !== "action") expireRef.current(last);
      },
    });
  }, [last, pushNotice, dismissNotice]);
}
