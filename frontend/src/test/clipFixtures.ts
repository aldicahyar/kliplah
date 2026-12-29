import type { components } from "../api/schema";

export function soloGroup(
  id: string,
  aspect = "9:16",
  status = "proposed",
): components["schemas"]["ClipGroupOut"] {
  return {
    primary_id: id,
    members: [{ id, aspect, status }],
  };
}
