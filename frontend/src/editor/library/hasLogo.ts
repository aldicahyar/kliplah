import { isRecord } from "../../lib/overlayEdit";

/** Whether the style of the clip, or else of its project, has a logo to show. */
export function hasLogo(style: Record<string, unknown>, projectStyle: Record<string, unknown>): boolean {
  const { logo } = { ...projectStyle, ...style };
  return isRecord(logo) && Boolean(logo.asset_id);
}
