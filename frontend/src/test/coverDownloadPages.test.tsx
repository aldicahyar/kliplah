import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import { ReadyRenderPage } from "../pages/ReadyRenderPage";
import { RenderedPage } from "../pages/RenderedPage";
import { capsule } from "./noticeHarness";
import {
  makeGroupMembers, makeVersionClip, makeVersionListResponse, jsonResp, openVersions, renderPage, stubCommonRoutes,
} from "./versionHarness";

const row = (id: string) => within(document.getElementById(`clip-${id}`)!);
const download = (id: string) => row(id).queryByRole("button", { name: "Unduh sampul" });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  ["Siap render", <ReadyRenderPage />, "ready"],
  ["Selesai render", <RenderedPage />, "rendered"],
] as const)("Unduh sampul di %s", (_title, page, status) => {
  function openPage(covers: Record<"asal" | "versi" | "lain", ClipCrossItem["cover_state"]>) {
    const pair = makeGroupMembers([{ id: "asal", aspect: "9:16", status }, { id: "versi", aspect: "16:9", status }]);
    const alone = makeGroupMembers([{ id: "lain", aspect: "9:16", status }]);
    const items = [
      makeVersionClip("asal", "asal", pair, { status, aspect: "9:16", cover_state: covers.asal }),
      makeVersionClip("versi", "asal", pair, { status, cover_state: covers.versi }),
      makeVersionClip("lain", "lain", alone, { status, aspect: "9:16", cover_state: covers.lain }),
    ];
    const asked: string[] = [];
    stubCommonRoutes((url) => {
      if (url.includes("/cover/")) {
        asked.push(url);
        return new Response("jpeg");
      }
      return url.startsWith("/api/clips") ? jsonResp(makeVersionListResponse(items)) : null;
    });
    renderPage(page);
    return asked;
  }

  it("is offered on a clip and on a version, only with a cover that can be made", async () => {
    openPage({ asal: "ok", versi: "ok", lain: "needs_frame" });
    await screen.findByText("Hook asal");
    openVersions("asal");
    expect(download("asal")).toBeInTheDocument();
    expect(download("versi")).toBeInTheDocument();
    expect(download("lain")).toBeNull();
  });

  it("saves the cover of that row and leaves its selection alone", async () => {
    Object.assign(URL, { createObjectURL: () => "blob:cover", revokeObjectURL: () => {} });
    const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const asked = openPage({ asal: "none", versi: "ok", lain: "none" });
    await screen.findByText("Hook asal");
    openVersions("asal");
    expect([download("asal"), download("lain")]).toEqual([null, null]);
    fireEvent.click(download("versi")!);
    await waitFor(() => expect(capsule()).toHaveTextContent("Sampul diunduh."));
    expect(asked).toEqual(["/api/clips/versi/cover/image"]);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(row("versi").getByRole("checkbox")).not.toBeChecked();
  });
});
