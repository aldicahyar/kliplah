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

/** A clip as it was before source labels: both switches off. */
export const NO_SOURCE_LABEL = { source_label_on: false, source_credit_on: false, source: null };

/** A clip as it was before covers, bumpers and keywords. */
export const NO_COVER = {
  hook_marks: [],
  cover: null, cover_state: "none" as const,
  bumpers: null, bumper_states: { intro: "none" as const, outro: "none" as const },
};

export const NO_SOURCE: components["schemas"]["SourceInfoOut"] = {
  platform: null,
  name: null,
  origin: "none",
  auto_platform: null,
  auto_name: null,
  suggestion: null,
  overridden: false,
  label_text: "",
  credit_text: "",
};

export const YOUTUBE_SOURCE: components["schemas"]["SourceInfoOut"] = {
  platform: "youtube",
  name: "Budi",
  origin: "youtube",
  auto_platform: "youtube",
  auto_name: "Budi",
  suggestion: null,
  overridden: false,
  label_text: "YT: Budi",
  credit_text: "Sumber: YouTube - Budi",
};
