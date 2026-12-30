import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewClipPlayer } from "../components/ReviewClipPlayer";
import { CARD } from "./bumperHelpers";
import { YOUTUBE_SOURCE } from "./clipFixtures";
import { resolveHookOverlayStyle, resolveSubtitleOverlayStyle } from "../lib/clipPreview";

const BOX = { enabled: true, opacity: 0.55, padding: 16, radius: 20, width: "text", filled: true, outline_width: 4 };
const EFFECTIVE_STYLE = {
  font_family: "Anton",
  subtitle: {
    enabled: true,
    size: 90,
    position: { anchor: "bottom", offset_y: 420 },
    box: { ...BOX, color: "#112233" },
  },
  hook: { enabled: true, duration: 3, size: 96, position: { anchor: "middle", offset_y: 192 }, box: { ...BOX, color: "#D7261E" } },
};
const LABEL = { id: "l1", type: "label", start: 0, end: 5, x: 0.5, y: 0.5, rotation: 0, text: "Promo", style: {} };

let detail: () => Response;
let detailRequests = 0;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function renderPlayer(lengthS = 10) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ReviewClipPlayer
        clipId="clip-1"
        projectId="proj-a"
        pieces={[{ project_id: "proj-a", start: 10, end: 10 + lengthS }]}
        projectRanges={null}
        hookText="Hook uji"
        hookStyle={resolveHookOverlayStyle(null, null)}
        subtitles={[{ id: 1, start: 0, end: 5, text: "halo dunia" }]}
        subtitleStyle={resolveSubtitleOverlayStyle(null, null)}
        overlays={[LABEL]}
        durationSec={lengthS}
      />
    </QueryClientProvider>,
  );
}

function boxFills(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll("svg.editor-text-box-layer path")).map((p) => p.getAttribute("fill"));
}

describe("ReviewClipPlayer", () => {
  beforeEach(() => {
    detailRequests = 0;
    detail = () => json({ id: "clip-1", effective_style: EFFECTIVE_STYLE });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === "PATCH") return json({ id: "proj-a" });
      if (url === "/api/clips/clip-1") {
        detailRequests += 1;
        return detail();
      }
      if (url.endsWith("/burned-subtitles")) {
        return json({
          detected: true, band_top: 0.82, band_bottom: 0.92, frames_checked: 16, frames_with_text: 11,
          subtitle_offset_y: 200, suggested_offset_y: 386, overlaps_current: true,
        });
      }
      if (url.endsWith("/transcript")) return json({ language: "id", duration: 60, sentences: [] });
      return json([]);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("draws subtitle, hook, and label boxes in the clip's effective style", async () => {
    const { container } = renderPlayer();
    await waitFor(() => expect(boxFills(container)).toEqual(["#D7261E", "#112233", "#000000"]));
    expect(screen.getByTestId("clip-subtitle-overlay").style.fontFamily).toContain("Anton");
    const hook = container.querySelector(".clip-hook-overlay") as HTMLElement;
    // The render places a "middle" hook offset_y (192 px = 10%) below the centre; jsdom folds the calc().
    expect(hook.style.top).toBe("calc(60%)");
  });

  it("keeps the simple text and says so when the clip style cannot be loaded", async () => {
    detail = () => json({ error: { code: "NOT_FOUND", message: "x" } }, 404);
    const { container } = renderPlayer();
    expect(await screen.findByText(/Gaya klip tidak bisa dimuat/)).toBeInTheDocument();
    expect(screen.getByTestId("clip-subtitle-overlay")).toHaveTextContent("halo dunia");
    expect(boxFills(container)).not.toContain("#112233");
  });

  it("shows the source label as a plain picture when the clip has it on", async () => {
    const source_label = { color: "#FFFFFF", box: { ...BOX, color: "#00AA00" } };
    detail = () =>
      json({
        id: "clip-1",
        effective_style: { ...EFFECTIVE_STYLE, source_label },
        source_label_on: true,
        source: YOUTUBE_SOURCE,
      });
    const { container } = renderPlayer();
    const text = await screen.findByText("YT: Budi");
    expect(boxFills(container)).toContain("#00AA00");
    expect(container.querySelector('[data-stage-key="source"]')).toBeNull();
    expect(text.closest("[tabindex]")).toBeNull();
  });

  it("leaves the source label out when it is on the outro card", async () => {
    const effective_style = { ...EFFECTIVE_STYLE, source_label: { timing: "outro" } };
    const bumpers = { intro: null, outro: CARD };
    detail = () => json({ id: "clip-1", effective_style, source_label_on: true, source: YOUTUBE_SOURCE, bumpers });
    // So short that the last seconds, where the label goes without a card, are the whole clip.
    const { container } = renderPlayer(3);
    await waitFor(() => expect(boxFills(container)).toContain("#112233"));
    expect(screen.queryByText("YT: Budi")).toBeNull();
  });

  it("leaves the source label out when the clip has it off", async () => {
    detail = () =>
      json({ id: "clip-1", effective_style: EFFECTIVE_STYLE, source_label_on: false, source: YOUTUBE_SOURCE });
    const { container } = renderPlayer();
    await waitFor(() => expect(boxFills(container)).toContain("#112233"));
    expect(screen.queryByText("YT: Budi")).toBeNull();
  });

  it("reloads the clip style after moving the project's subtitles", async () => {
    renderPlayer();
    fireEvent.click(await screen.findByRole("button", { name: "Geser subtitel ke atas" }));
    await waitFor(() => expect(detailRequests).toBe(2));
  });
});
