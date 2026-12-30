import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import type { PlatformLimits } from "../api/system";
import { ClipEntry } from "../components/ClipEntry";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipCrossItem> = {}): ClipCrossItem {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 88,
    llm_score: 85,
    heatmap_bonus: 3,
    signal_bonus: 0,
    category: "insight",
    reason: "Penjelasan ringkas dan padat.",
    pieces: [{ start_sec: 10, end_sec: 85 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Kenapa AI lokal makin cepat",
    hook_options: [],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "proposed",
    needs_rerender: false,
    output_path: null,
    generated_by_model: "gemini-2.5-flash",
    created_at: "2026-11-30T00:00:00Z",
    updated_at: "2026-11-30T00:00:00Z",
    duration_sec: 75,
    project_title: "Diskusi AI",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "proposed"),
    ...overrides,
  };
}

const DEFAULT_ESTIMATED_LIMITS: PlatformLimits = {
  tiktok: { max_sec: 60, estimated: true, note: "Perkiraan batas aman TikTok" },
  reels: { max_sec: 90, estimated: true, note: "Perkiraan batas aman Reels" },
  shorts: { max_sec: 60, estimated: true, note: "Perkiraan batas aman Shorts" },
};

describe("ClipEntry model attribution & duration warnings", () => {
  it("renders generated_by_model metadata cleanly as uppercase monochrome label", () => {
    render(
      <ClipEntry
        variant="compact"
        clip={makeClip({ generated_by_model: "gemini-2.5-flash", duration_sec: 45 })}
        selected={false}
        onToggleSelect={vi.fn()}
        platformLimits={DEFAULT_ESTIMATED_LIMITS}
      />,
    );

    const modelTag = screen.getByText("MODEL: GEMINI-2.5-FLASH");
    expect(modelTag).toBeInTheDocument();
    expect(modelTag).toHaveClass("clip-model-tag");
  });

  it("displays underlined uppercase monochrome warning for exceeded estimated limits without flagging compliant platforms", () => {
    render(
      <ClipEntry
        variant="compact"
        clip={makeClip({ duration_sec: 75 })}
        selected={false}
        onToggleSelect={vi.fn()}
        platformLimits={DEFAULT_ESTIMATED_LIMITS}
      />,
    );

    const warning = screen.getByText("MELEBIHI PERKIRAAN TIKTOK 60D · SHORTS 60D");
    expect(warning).toBeInTheDocument();
    expect(warning).toHaveClass("clip-duration-warning");
    expect(warning.textContent).not.toContain("REELS");
  });

  it("shows no duration warning when clip duration is within all platform limits", () => {
    const { container } = render(
      <ClipEntry
        variant="compact"
        clip={makeClip({ duration_sec: 45 })}
        selected={false}
        onToggleSelect={vi.fn()}
        platformLimits={DEFAULT_ESTIMATED_LIMITS}
      />,
    );

    expect(container.querySelector(".clip-duration-warning")).toBeNull();
    expect(screen.queryByText(/MELEBIHI/i)).not.toBeInTheDocument();
  });

  it("uses MELEBIHI BATAS when exceeded platform limits are verified (estimated: false)", () => {
    const verifiedLimits: PlatformLimits = {
      tiktok: { max_sec: 60, estimated: false, note: "Terverifikasi" },
      reels: { max_sec: 90, estimated: false, note: "Terverifikasi" },
      shorts: { max_sec: 60, estimated: false, note: "Terverifikasi" },
    };

    render(
      <ClipEntry
        variant="compact"
        clip={makeClip({ duration_sec: 75 })}
        selected={false}
        onToggleSelect={vi.fn()}
        platformLimits={verifiedLimits}
      />,
    );

    const warning = screen.getByText("MELEBIHI BATAS TIKTOK 60D · SHORTS 60D");
    expect(warning).toBeInTheDocument();
    expect(warning).toHaveClass("clip-duration-warning");
  });
});
