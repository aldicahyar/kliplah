import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useProjectActivity } from "../api/activity";
import {
  BASE_TITLE,
  NOTICE_TEXT,
  buildTabTitle,
  detectFinished,
  type FinishedNotice,
} from "../lib/activity";
import { canNotify, readNotifyEnabled } from "../lib/notifyPrefs";

export function ActivityObserver(): null {
  const navigate = useNavigate();
  const { data, isError } = useProjectActivity();
  const prevActiveIdsRef = useRef<Set<string> | null>(null);
  const [finished, setFinished] = useState<FinishedNotice | null>(null);

  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden) {
        setFinished(null);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!data || !Array.isArray(data.active)) {
      return;
    }
    const nextIds = new Set(data.active.map((a) => a.id));
    const prevIds = prevActiveIdsRef.current;
    prevActiveIdsRef.current = nextIds;
    if (prevIds === null) {
      return;
    }
    const transitions = detectFinished(prevIds, data);
    if (transitions.length === 0) {
      return;
    }
    if (document.hidden) {
      setFinished(transitions[0]);
      if (readNotifyEnabled() && canNotify() && Notification.permission === "granted") {
        for (const t of transitions) {
          const notice = new Notification(NOTICE_TEXT[t.status].notify, {
            body: t.title ?? "Project",
            tag: t.id,
          });
          notice.onclick = () => {
            window.focus();
            navigate(`/?highlight=${t.id}`);
            notice.close();
          };
        }
      }
    }
  }, [data, navigate]);

  useEffect(() => {
    if (isError) {
      document.title = BASE_TITLE;
      return;
    }
    document.title = buildTabTitle(Array.isArray(data?.active) ? data.active : [], finished);
  }, [data, finished, isError]);

  useEffect(() => {
    return () => {
      document.title = BASE_TITLE;
    };
  }, []);

  return null;
}
