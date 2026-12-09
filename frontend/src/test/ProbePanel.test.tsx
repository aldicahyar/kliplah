import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { ProbeResult } from "../api/projects";
import { ProbePanel } from "../components/ProbePanel";

function probe(overrides: Partial<ProbeResult> = {}): ProbeResult {
  return {
    title: "Video Uji",
    channel: "Kanal",
    description: null,
    duration: 1800,
    chapters: [],
    has_heatmap: false,
    heatmap_ranges: [],
    subtitles: { manual: ["id"], auto: [] },
    has_live_chat: false,
    transcript_source_auto: "youtube_manual",
    source_language_hint: "id",
    subtitle_plan: { source: "youtube_manual", language: "id", needs_translation: false },
    translation_engine: "none",
    estimate: {
      process_minutes: 40,
      breakdown: {},
      disk_gb: 1.2,
      basis: [],
    },
    estimated_download_bytes: null,
    resolution_options: [],
    default_download_height: 1080,
    warnings: [],
    ...overrides,
  };
}

describe("ProbePanel", () => {
  it("menampilkan asal perkiraan", () => {
    render(
      <MemoryRouter>
        <ProbePanel
          data={probe({
            estimate: {
              process_minutes: 40,
              breakdown: {},
              disk_gb: 1.2,
              basis: [
                {
                  stage: "moments",
                  group: "utuh",
                  model: null,
                  sec_per_min: 84,
                  fixed_sec: 0,
                  samples: 5,
                  source: "history",
                },
              ],
            },
          })}
          isLoading={false}
          errorMessage={null}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("Dari riwayat 5 project")).toBeInTheDocument();
  });

  it("basis kosong tanpa keterangan", () => {
    render(
      <MemoryRouter>
        <ProbePanel data={probe()} isLoading={false} errorMessage={null} />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/riwayat|Rumus bawaan/)).not.toBeInTheDocument();
  });
});
