import { useEffect, useRef, type RefObject } from "react";

/** False once the component has gone: what ends after that must not land in another place or clip. */
export function useOpenRef(): RefObject<boolean> {
  const openRef = useRef(true);
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  return openRef;
}
