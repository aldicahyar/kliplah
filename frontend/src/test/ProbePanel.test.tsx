import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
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

  it("mengganti pilihan memperbarui menit, GB, dan disk_warning tanpa fetch, dan memakai Fokus wajah", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const data = probe({
      estimate: { process_minutes: 40, breakdown: {}, disk_gb: 1.2, basis: [] },
      estimated_download_bytes: 200_000_000,
      default_download_height: 1080,
      resolution_options: [
        {
          height: 1080,
          label: "1080p",
          estimated_bytes: 200_000_000,
          disk_gb: 1.2,
          process_minutes: 40,
          breakdown: {},
          basis: [],
          disk_warning: null,
        },
        {
          height: 1440,
          label: "1440p",
          estimated_bytes: 500_000_000,
          disk_gb: 2.8,
          process_minutes: 58,
          breakdown: {},
          basis: [],
          disk_warning: "Unduhan ini (sekitar 477 MB) akan membuat sisa disk di bawah batas 20 GB.",
        },
      ],
    });

    function Harness() {
      const [h, setH] = useState(1080);
      return (
        <MemoryRouter>
          <ProbePanel data={data} isLoading={false} errorMessage={null} selectedHeight={h} onSelectHeight={setH} />
        </MemoryRouter>
      );
    }

    render(<Harness />);
    expect(screen.getByText(/40 menit · 1\.2 GB/)).toBeInTheDocument();
    expect(screen.getByText(/Fokus wajah/)).toBeInTheDocument();
    expect(screen.queryByText(/face_crop/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /1440p/ }));
    expect(screen.getByText(/58 menit · 2\.8 GB/)).toBeInTheDocument();
    expect(screen.getByText(/Unduhan ini \(sekitar 477 MB\)/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Kelola penyimpanan" })).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("tanpa opsi resolusi, angka estimate tetap tampil", () => {
    render(
      <MemoryRouter>
        <ProbePanel
          data={probe({
            estimate: { process_minutes: 33, breakdown: {}, disk_gb: 1.5, basis: [] },
            resolution_options: [],
          })}
          isLoading={false}
          errorMessage={null}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/33 menit · 1\.5 GB/)).toBeInTheDocument();
  });

  it("disk di bawah 0,1 GB tampil sebagai < 0.1 GB, bukan 0 GB", () => {
    render(
      <MemoryRouter>
        <ProbePanel
          data={probe({
            estimate: { process_minutes: 6, breakdown: {}, disk_gb: 0, basis: [] },
            resolution_options: [],
          })}
          isLoading={false}
          errorMessage={null}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/6 menit · < 0\.1 GB/)).toBeInTheDocument();
    expect(screen.queryByText(/· 0 GB/)).not.toBeInTheDocument();
  });
});
