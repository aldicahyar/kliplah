import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoverDownloadButton, type CoverDownloadButtonProps } from "../components/CoverDownloadButton";
import { COVER, FRAME_BASE, advance, button, coverServer, errorResponse, openPanel, press, queryButton } from "./coverHelpers";
import { capsule, queryCapsule, renderWithNotices } from "./noticeHarness";

let server: ReturnType<typeof coverServer>;
const saved = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  server = coverServer();
  saved.mockClear();
  Object.assign(URL, { createObjectURL: () => "blob:cover", revokeObjectURL: () => {} });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(saved);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const images = () => server.calls.filter((call) => call === "GET /image").length;

function show(props: Partial<CoverDownloadButtonProps> = {}) {
  const onRow = vi.fn();
  renderWithNotices(
    <QueryClientProvider client={new QueryClient()}>
      <div onClick={onRow}>
        <CoverDownloadButton clipId="c1" className="link-act" {...props} />
      </div>
    </QueryClientProvider>,
  );
  return onRow;
}

describe("CoverDownloadButton", () => {
  it("saves the cover once and says so, without choosing the row around it", async () => {
    let answer: (response: Response) => void = () => {};
    server.image = () => new Promise<Response>((resolve) => { answer = resolve; });
    const onRow = show();
    await press("Unduh sampul");
    expect(onRow).not.toHaveBeenCalled();
    expect(button("Menyiapkan sampul...")).toBeDisabled();
    fireEvent.click(button("Menyiapkan sampul..."));
    expect(saved).not.toHaveBeenCalled();
    answer(new Response("jpeg"));
    await advance(0);
    expect(capsule()).toHaveTextContent("Sampul diunduh.");
    expect([saved.mock.calls.length, images()]).toEqual([1, 1]);
    expect(button("Unduh sampul")).toBeEnabled();
  });

  it("shows why it failed next to the button and can be tried again", async () => {
    server.image = () => errorResponse("Video sumber sudah dihapus.", 409);
    show();
    await press("Unduh sampul");
    expect(screen.getByRole("alert")).toHaveTextContent("Video sumber sudah dihapus.");
    expect([saved.mock.calls.length, queryCapsule()]).toEqual([0, null]);
    server.image = () => new Response("jpeg");
    await press("Unduh sampul");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["was not saved", async () => false],
    ["failed to save", async () => { throw new Error("jaringan"); }],
  ])("downloads nothing when the newest change %s", async (_name, beforeDownload) => {
    show({ beforeDownload });
    await press("Unduh sampul");
    expect(screen.getByRole("alert")).toHaveTextContent("Perubahan belum tersimpan. Coba lagi.");
    expect(images()).toBe(0);
  });
});

describe("downloading from the cover menu", () => {
  it("download includes text still being typed", async () => {
    const { log } = await openPanel();
    const order: string[] = [];
    log.flushNow = async () => {
      order.push(`save ${log.cover?.text} ${log.steps}`);
      return true;
    };
    server.image = () => {
      order.push("image");
      return new Response("jpeg");
    };
    fireEvent.change(screen.getByRole("textbox", { name: "Teks utama" }), { target: { value: "PIKIR ULANG" } });
    expect(log.steps).toBe(0);
    await press("Unduh sampul");
    expect(order).toEqual(["save PIKIR ULANG 1", "image"]);
  });

  it.each([
    ["no cover", { cover: null }],
    ["a frame that is gone", { cover: { ...COVER, base: { ...FRAME_BASE, source_t: 90 } } }],
  ])("is not offered with %s", async (_name, options) => {
    await openPanel(options);
    expect(queryButton("Unduh sampul")).toBeNull();
  });
});
