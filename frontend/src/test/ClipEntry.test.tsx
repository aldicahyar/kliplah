import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import { ClipEntry } from "../components/ClipEntry";

function makeClip(aspect: string): ClipCrossItem {
  return {
    id: `clip-${aspect}`,
    project_id: "proj-1",
    project_title: "Judul Proyek",
    project_content_type: "general",
    kind: "single",
    origin: "ai",
    status: "pending_review",
    rank: 1,
    score: 88,
    aspect,
    hook_text: "Judul klip uji",
    hook_options: [],
    reason: "Alasan uji",
    category: "insight",
    pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
    duration_sec: 10,
    layout_segments: [{ start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0 }],
    subtitles: [],
    overlays: [],
    captions: {},
    edited_fields: [],
    style_override: {},
    generated_by_model: null,
    platform_uploads: [],
    output_path: null,
    render_error: null,
    materials_status: "idle",
    materials_error: null,
    created_at: "2026-12-28T00:00:00Z",
    updated_at: "2026-12-28T00:00:00Z",
  } as unknown as ClipCrossItem;
}

function renderEntry(clip: ClipCrossItem, previewEnabled = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ClipEntry
        variant="lead"
        clip={clip}
        selected={false}
        onToggleSelect={vi.fn()}
        previewEnabled={previewEnabled}
      />
    </QueryClientProvider>,
  );
}

describe("components/ClipEntry aspect ratio display", () => {
  it("shows 16:9 placeholder, meta label, and fitted image inside a 9:16 thumb frame", () => {
    const { container } = renderEntry(makeClip("16:9"));
    const img = screen.getByAltText("Cuplikan Judul klip uji") as HTMLImageElement;
    expect(img.closest<HTMLElement>(".clip-thumb-media")?.style.aspectRatio).toBe("1920 / 1080");
    expect(screen.getByText("16:9")).toBeInTheDocument();

    fireEvent.error(img);
    const placeholder = container.querySelector(".clip-thumb-placeholder") as HTMLElement;
    expect(placeholder).toHaveTextContent("16:9");
  });

  it("shows 9:16 for portrait clips", () => {
    const { container } = renderEntry(makeClip("9:16"));
    const img = screen.getByAltText("Cuplikan Judul klip uji") as HTMLImageElement;
    expect(img.closest<HTMLElement>(".clip-thumb-media")?.style.aspectRatio).toBe("1080 / 1920");
    expect(screen.getByText("9:16")).toBeInTheDocument();

    fireEvent.error(img);
    const placeholder = container.querySelector(".clip-thumb-placeholder") as HTMLElement;
    expect(placeholder).toHaveTextContent("9:16");
  });

  it("positions hook overlay inside the aspect-fitted media box, not the outer 9:16 frame", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ClipEntry
          variant="lead"
          clip={makeClip("16:9")}
          selected={false}
          onToggleSelect={vi.fn()}
          previewEnabled={true}
        />
      </QueryClientProvider>,
    );
    const mediaBox = container.querySelector(".clip-thumb-media") as HTMLElement;
    expect(mediaBox.style.aspectRatio).toBe("1920 / 1080");
    expect(mediaBox.querySelector(".clip-hook-overlay")).not.toBeNull();
  });

  it("keeps the whole source frame in the thumbnail and scales the hook with its height", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8").replace(/\r\n/g, "\n");
    const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split("}")[0] ?? "";
    expect(rule(".clip-thumb-img")).toContain("object-fit: contain");
    expect(rule(".clip-thumb-media")).toContain("container-type: size");
    expect(rule(".clip-thumb-media .clip-hook-overlay")).toMatch(/font-size: clamp\([^)]*cqh[^)]*\)/);
  });
});

it("draws the title of a clip in two colors", () => {
  const { container } = renderEntry({
    ...makeClip("9:16"),
    output_path: "out.mp4",
    hook_marks: [{ i: 1, by: "user" }],
    style_override: { hook: { mark_color: "#E53935" } },
  }, true);
  const word = container.querySelector<HTMLElement>(".clip-hook-overlay [data-marked]");
  expect(word?.textContent?.trim()).toBe("klip");
  expect(word?.style.color).toBe("rgb(229, 57, 53)");
});
