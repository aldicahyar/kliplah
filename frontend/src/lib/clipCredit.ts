import type { components } from "../api/schema";

interface CreditedClip {
  source_credit_on: boolean;
  source?: components["schemas"]["SourceInfoOut"] | null;
}

/** The line that names the source in this clip's caption, or "" when the clip has none. */
export function clipCredit(clip: CreditedClip): string {
  return clip.source_credit_on ? (clip.source?.credit_text ?? "") : "";
}
