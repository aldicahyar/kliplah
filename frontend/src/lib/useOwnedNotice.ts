import { useCallback, useEffect, useMemo, useRef } from "react";
import type { NoticeApi, NoticeId, NoticeInput } from "../components/notice/notice";
import { useNotice } from "../components/notice/NoticeProvider";

/**
 * `useNotice` for a button that only makes sense on one page: its notice is dismissed when the
 * component unmounts or `scopeKey` changes. Notices without a button stay.
 */
export function useOwnedNotice(scopeKey?: string): NoticeApi {
  const { pushNotice, dismissNotice } = useNotice();
  const ownedRef = useRef<NoticeId | null>(null);

  const pushOwned = useCallback(
    (input: NoticeInput) => {
      const id = pushNotice(input);
      if (input.action) ownedRef.current = id;
      return id;
    },
    [pushNotice],
  );

  useEffect(
    () => () => {
      if (ownedRef.current !== null) dismissNotice(ownedRef.current);
      ownedRef.current = null;
    },
    [dismissNotice, scopeKey],
  );

  return useMemo(() => ({ pushNotice: pushOwned, dismissNotice }), [pushOwned, dismissNotice]);
}
