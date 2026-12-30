import { useEffect, useRef } from "react";
import { useCoverMaterials } from "../../../api/cover";

/** Materials of the clip, asked for again after every save: the place of the candidates depends on the saved ratio. */
export function useFreshMaterials(clipId: string, updatedAt: string) {
  const query = useCoverMaterials(clipId, true);
  const { refetch } = query;
  const askedForRef = useRef(updatedAt);
  useEffect(() => {
    if (askedForRef.current === updatedAt) return;
    askedForRef.current = updatedAt;
    void refetch();
  }, [updatedAt, refetch]);
  return query;
}
