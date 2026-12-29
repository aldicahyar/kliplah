import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import { useVersionDisclosure } from "../lib/useVersionDisclosure";
import { hiddenVersionNotes, nextFocusAfter, versionsLabel } from "../lib/versionDisclosure";
import { ReadyRenderPage } from "../pages/ReadyRenderPage";
import { RenderedPage } from "../pages/RenderedPage";
import { ReviewQueuePage } from "../pages/ReviewQueuePage";
import { capsule } from "./noticeHarness";
import {
  jsonResp,
  makeGroupMembers,
  makeVersionClip,
  makeVersionListResponse,
  openVersions,
  renderPage,
  stubCommonRoutes,
} from "./versionHarness";

type RenderJob = NonNullable<ClipCrossItem["active_render_job"]>;

function makeJob(status: string): RenderJob {
  return { id: "job-1", status, progress: 0, error_code: null, error_message: null };
}

/** Primary "p" (9:16) with versions "v" (16:9) and "s" (1:1), followed by the unrelated clip "solo". */
function makeGroup(status: string) {
  const members = makeGroupMembers([
    { id: "p", aspect: "9:16", status },
    { id: "v", aspect: "16:9", status },
    { id: "s", aspect: "1:1", status },
  ]);
  return {
    p: makeVersionClip("p", "p", members, { aspect: "9:16", status }),
    v: makeVersionClip("v", "p", members, { aspect: "16:9", status }),
    s: makeVersionClip("s", "p", members, { aspect: "1:1", status }),
    solo: makeVersionClip("solo", "solo", makeGroupMembers([{ id: "solo", aspect: "9:16", status }]), {
      aspect: "9:16",
      status,
    }),
  };
}

function stubClips(items: ClipCrossItem[]) {
  return stubCommonRoutes((url, init) => {
    if (url === "/api/clips/bulk" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { ids: string[] };
      return jsonResp({ ok: body.ids, errors: {} });
    }
    if (url.endsWith("/ready") && init?.method === "POST") return jsonResp(items[0]);
    if (url.startsWith("/api/clips?")) return jsonResp(makeVersionListResponse(items));
    return null;
  });
}

const row = (id: string) => document.getElementById(`clip-${id}`);
const toggleOf = (id: string) => within(row(id)!).getByRole("button", { name: /^\d+ versi: / });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("version disclosure wording and focus order", () => {
  it("names the versions and reports what is hidden inside them", () => {
    const { v, s } = makeGroup("ready");
    expect(versionsLabel([v])).toBe("1 versi: 16:9");
    expect(versionsLabel([v, s])).toBe("2 versi: 16:9, 1:1");
    expect(hiddenVersionNotes([v, s], ["p"])).toEqual([]);
    expect(hiddenVersionNotes([v, s], ["v", "s"])).toEqual(["2 dipilih"]);
    expect(
      hiddenVersionNotes(
        [
          { ...v, status: "render_failed" },
          { ...v, active_render_job: makeJob("queued") },
          { ...v, status: "render_failed", active_render_job: makeJob("queued") },
          { ...v, active_render_job: makeJob("running") },
          { ...v, status: "rendering", active_render_job: makeJob("running") },
          { ...v, materials_status: "failed" },
        ],
        ["v"],
      ),
    ).toEqual(["6 dipilih", "2 gagal", "2 mengantre", "2 sedang dirender"]);
  });

  it("moves on to a clip's own version first, then to the nearest clip on screen", () => {
    const { p, v, s, solo } = makeGroup("proposed");
    const all = [p, v, s, solo];
    expect(nextFocusAfter(p, all, [p, solo])).toBe("v");
    expect(nextFocusAfter(solo, all, [p, solo])).toBe("p");
    expect(nextFocusAfter(v, all, all)).toBe("s");
    expect(nextFocusAfter(solo, [solo], [solo])).toBeNull();
  });
});

describe("version disclosure on the list pages", () => {
  it.each([
    ["Antrean tinjau", <ReviewQueuePage key="r" />, "proposed"],
    ["Siap render", <ReadyRenderPage key="s" />, "ready"],
    ["Selesai render", <RenderedPage key="d" />, "rendered"],
  ])("%s keeps versions closed until the toggle is pressed, and keeps their selection", async (_name, page, status) => {
    const { p, v, s, solo } = makeGroup(status);
    stubClips([p, v, s, solo]);
    renderPage(page);
    await waitFor(() => expect(row("p")).toBeInTheDocument());

    expect(row("v")).toBeNull();
    expect(within(row("solo")!).queryByRole("button", { name: /versi: / })).toBeNull();
    const toggle = toggleOf("p");
    expect(toggle).toHaveAccessibleName("2 versi: 16:9, 1:1");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(region).not.toBeVisible();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(region).toBeVisible();
    expect(region).toContainElement(row("v"));
    expect(row("s")!.parentElement).toHaveClass("version-row-wrap--last");
    fireEvent.click(within(region).getByRole("checkbox", { name: "Pilih versi 16:9" }));

    fireEvent.click(toggle);
    expect(row("v")).toBeNull();
    expect(toggle).toHaveAccessibleName("2 versi: 16:9, 1:1 · 1 dipilih");
    fireEvent.click(toggle);
    expect(toggle).toHaveAccessibleName("2 versi: 16:9, 1:1");
    expect(within(region).getByRole("checkbox", { name: "Pilih versi 16:9" })).toBeChecked();
  });

  it("opens by itself for a highlighted version, and can still be closed", async () => {
    const { p, v, s, solo } = makeGroup("rendered");
    stubClips([p, v, s, solo]);
    renderPage(<RenderedPage />, "/selesai?highlight=v");
    await waitFor(() => expect(row("v")).toBeInTheDocument());
    expect(row("v")).toHaveAttribute("data-highlighted", "true");
    fireEvent.click(toggleOf("p"));
    expect(row("v")).toBeNull();
  });

  it("does not open when the highlight is the primary clip itself", async () => {
    const { p, v, s } = makeGroup("ready");
    stubClips([p, v, s]);
    renderPage(<ReadyRenderPage />, "/siap-render?highlight=p");
    await waitFor(() => expect(row("p")).toBeInTheDocument());
    expect(toggleOf("p")).toHaveAttribute("aria-expanded", "false");
  });

  it("opens again when the same highlight link is followed after closing", () => {
    const { p, v } = makeGroup("ready");
    function Probe() {
      const navigate = useNavigate();
      const { isOpen, toggle } = useVersionDisclosure([p, v], "v");
      return (
        <>
          <p>{isOpen("p") ? "terbuka" : "tertutup"}</p>
          <button type="button" onClick={() => toggle("p")}>Alih</button>
          <button type="button" onClick={() => navigate("/siap-render?highlight=v")}>Ikuti tautan</button>
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={["/siap-render?highlight=v"]}>
        <Probe />
      </MemoryRouter>,
    );
    expect(screen.getByText("terbuka")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Alih" }));
    expect(screen.getByText("tertutup")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ikuti tautan" }));
    expect(screen.getByText("terbuka")).toBeInTheDocument();
  });
});

describe("Siap render: Render rasio terpilih in the action row", () => {
  it("sits right after Render klip ini, counts closed ticked versions, and keeps ticks outside the group", async () => {
    const { p, v, s, solo } = makeGroup("ready");
    const fetchMock = stubClips([p, v, s, solo]);
    renderPage(<ReadyRenderPage />);
    await waitFor(() => expect(row("p")).toBeInTheDocument());

    fireEvent.click(within(row("solo")!).getByRole("checkbox"));
    openVersions("p");
    fireEvent.click(screen.getByRole("checkbox", { name: "Pilih versi 16:9" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pilih versi 1:1" }));
    fireEvent.click(toggleOf("p"));
    const renderTicked = screen.getByRole("button", { name: "Render rasio terpilih (2)" });
    const actions = row("p")!.querySelector(".clip-actions")!;
    const names = within(actions as HTMLElement).getAllByRole("button").map((b) => b.textContent);
    expect(names[0]).toMatch(/^Render klip ini/);
    expect(names[1]).toBe("Render rasio terpilih (2)");

    fireEvent.click(renderTicked);
    await waitFor(() => expect(capsule()).toHaveTextContent("2 klip masuk antrean render"));
    const bulk = fetchMock.mock.calls.find(([url]) => url === "/api/clips/bulk")!;
    expect(JSON.parse(String(bulk[1]?.body))).toEqual({ ids: ["v", "s"], action: "render" });
    expect(within(row("solo")!).getByRole("checkbox")).toBeChecked();
    expect(toggleOf("p")).toHaveAccessibleName("2 versi: 16:9, 1:1");
  });

  it("moves to the first listed clip when the primary is elsewhere", async () => {
    const { v, s } = makeGroup("ready");
    stubClips([v, s]);
    renderPage(<ReadyRenderPage />);
    await waitFor(() => expect(row("v")).toBeInTheDocument());
    fireEvent.click(within(row("s")!).getByRole("checkbox"));
    expect(within(row("v")!).getByRole("button", { name: "Render rasio terpilih (1)" })).toBeEnabled();
    expect(within(row("s")!).queryByRole("button", { name: /Render rasio terpilih/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /versi: / })).toBeNull();
  });

  it("mentions queued versions while closed", async () => {
    const { p, v, s } = makeGroup("ready");
    stubClips([p, { ...v, active_render_job: makeJob("queued") }, s]);
    renderPage(<ReadyRenderPage />);
    await waitFor(() => expect(row("p")).toBeInTheDocument());
    expect(toggleOf("p")).toHaveAccessibleName("2 versi: 16:9, 1:1 · 1 mengantre");
  });
});

describe("Antrean tinjau: closed versions and the keyboard", () => {
  async function openReview() {
    const { p, v, s, solo } = makeGroup("proposed");
    const fetchMock = stubClips([p, v, s, solo]);
    renderPage(<ReviewQueuePage />, "/tinjau");
    await waitFor(() => expect(row("p")).toBeInTheDocument());
    return fetchMock;
  }

  it("J and K skip closed versions and visit open ones", async () => {
    await openReview();
    fireEvent.keyDown(window, { key: "j" });
    expect(row("solo")).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "k" });
    expect(row("p")).toHaveAttribute("data-focused", "true");
    openVersions("p");
    fireEvent.keyDown(window, { key: "j" });
    expect(row("v")).toHaveAttribute("data-focused", "true");
  });

  it("closing moves focus from a playing version to its primary clip and stops the preview", async () => {
    await openReview();
    openVersions("p");
    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(within(row("v")!).getByRole("button", { name: /Putar cuplikan sumber/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    fireEvent.click(toggleOf("p"));
    expect(row("v")).toBeNull();
    expect(row("p")).toHaveAttribute("data-focused", "true");

    fireEvent.click(toggleOf("p"));
    expect(row("p")).toHaveAttribute("data-focused", "true");
    expect(screen.getByRole("article", { name: "Versi 16:9" })).toBeInTheDocument();
    expect(document.querySelector('.clip-thumb-trigger[aria-expanded="true"]')).toBeNull();
  });

  it("closed versions stay in the bulk selection", async () => {
    const fetchMock = await openReview();
    openVersions("p");
    fireEvent.click(screen.getByRole("checkbox", { name: "Pilih versi 16:9" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pilih versi 1:1" }));
    fireEvent.click(toggleOf("p"));
    const bar = screen.getByRole("region", { name: "Aksi klip terpilih" });
    expect(bar).toHaveTextContent("2 dipilih");
    fireEvent.click(within(bar).getByRole("button", { name: /Setuju/ }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/clips/bulk")).toBe(true));
    const bulk = fetchMock.mock.calls.find(([url]) => url === "/api/clips/bulk")!;
    expect(JSON.parse(String(bulk[1]?.body))).toEqual({ ids: ["v", "s"], action: "ready" });
  });

  it("approving a primary clip hands focus to its version, which then stands on its own", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openReview();
    fireEvent.keyDown(window, { key: "a" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await waitFor(() => expect(row("p")).toBeNull());
    expect(row("v")).toHaveAttribute("data-focused", "true");
    expect(within(row("v")!).getByRole("heading", { name: "Hook v" })).toBeInTheDocument();
  });
});
