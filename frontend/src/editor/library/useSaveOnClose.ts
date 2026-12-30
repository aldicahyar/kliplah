import { useEffect, useRef } from "react";

/** What was typed is kept when the panel closes before the field was left. */
export function useSaveOnClose(save: () => void) {
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => saveRef.current(), []);
}
