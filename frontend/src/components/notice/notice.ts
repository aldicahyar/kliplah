import { UNDO_MS } from "../../lib/useReviewUndo";

export const NOTICE_MS = 4000;
export const NOTICE_ACTION_MS = UNDO_MS;

export type NoticeIcon = "done" | "info";
export type NoticeEndReason = "action" | "timeout" | "replaced" | "dismissed";
export type NoticeId = number;

export interface NoticeInput {
  message: string;
  icon?: NoticeIcon;
  action?: { label: string; onClick: () => void };
  /** Runs exactly once, synchronously, when this notice stops being the active one. */
  onEnd?: (reason: NoticeEndReason) => void;
}

export interface Notice extends NoticeInput {
  id: NoticeId;
}

export interface NoticeApi {
  pushNotice: (input: NoticeInput) => NoticeId;
  dismissNotice: (id: NoticeId) => void;
}
