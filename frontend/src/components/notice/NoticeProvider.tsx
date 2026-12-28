import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  NOTICE_ACTION_MS,
  NOTICE_MS,
  type Notice,
  type NoticeApi,
  type NoticeEndReason,
  type NoticeId,
  type NoticeInput,
} from "./notice";
import { NoticeCapsule } from "./NoticeCapsule";
import { useNoticeTimer } from "./useNoticeTimer";

const NoticeContext = createContext<NoticeApi | null>(null);

/** Only tests render without a provider. */
const NOOP_NOTICE: NoticeApi = {
  pushNotice: () => 0,
  dismissNotice: () => {},
};

/** Holds the one notice the whole app shows, and its only timer. */
export function NoticeProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<Notice | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // Callbacks run from here, never from a state updater: StrictMode runs updaters twice.
  const activeRef = useRef<Notice | null>(null);
  const lastIdRef = useRef<NoticeId>(0);

  const end = useCallback((id: NoticeId, reason: NoticeEndReason): Notice | null => {
    const current = activeRef.current;
    if (!current || current.id !== id) return null;
    activeRef.current = null;
    setActive(null);
    current.onEnd?.(reason);
    return current;
  }, []);

  const pushNotice = useCallback((input: NoticeInput): NoticeId => {
    const id = ++lastIdRef.current;
    const previous = activeRef.current;
    const next = { ...input, id };
    // Set before the old onEnd runs, so a notice pushed from inside it replaces this one.
    activeRef.current = next;
    setActive(next);
    previous?.onEnd?.("replaced");
    return id;
  }, []);

  const dismissNotice = useCallback((id: NoticeId) => void end(id, "dismissed"), [end]);
  const expire = useCallback((id: NoticeId) => void end(id, "timeout"), [end]);
  const runAction = useCallback((id: NoticeId) => end(id, "action")?.action?.onClick(), [end]);

  useNoticeTimer(
    active?.id ?? null,
    active?.action ? NOTICE_ACTION_MS : NOTICE_MS,
    hovered || focused,
    expire,
  );

  const api = useMemo(() => ({ pushNotice, dismissNotice }), [pushNotice, dismissNotice]);

  return (
    <NoticeContext.Provider value={api}>
      {/* Before the page, so the capsule button is the first Tab stop. */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {active ? <span key={active.id}>{active.message}</span> : null}
      </div>
      <NoticeCapsule
        notice={active}
        onAction={runAction}
        onHoverChange={setHovered}
        onFocusChange={setFocused}
      />
      {children}
    </NoticeContext.Provider>
  );
}

export function useNotice(): NoticeApi {
  return useContext(NoticeContext) ?? NOOP_NOTICE;
}
