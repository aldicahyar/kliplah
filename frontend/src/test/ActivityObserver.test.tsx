import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityObserver } from "../components/ActivityObserver";
import { BASE_TITLE } from "../lib/activity";
import { writeNotifyEnabled } from "../lib/notifyPrefs";

function LocationDisplay() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

function renderObserver(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/tinjau"]}>
        <ActivityObserver />
        <Routes>
          <Route path="*" element={<LocationDisplay />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function jsonResponse(data: unknown, ok = true, status = 200) {
  return Promise.resolve({
    ok,
    status,
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(JSON.stringify(data)),
  } as Response);
}

describe("ActivityObserver", () => {
  const originalNotification = globalThis.Notification;
  let hidden = false;
  let lastNotice: { onclick: (() => void) | null; close: ReturnType<typeof vi.fn> } | null = null;
  let NotificationMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.localStorage.clear();
    document.title = BASE_TITLE;
    hidden = false;
    lastNotice = null;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });
    NotificationMock = vi.fn().mockImplementation(() => {
      const instance = { onclick: null as (() => void) | null, close: vi.fn() };
      lastNotice = instance;
      return instance;
    });
    (NotificationMock as unknown as { permission: string }).permission = "granted";
    Object.defineProperty(globalThis, "Notification", {
      value: NotificationMock,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.title = BASE_TITLE;
    if (originalNotification === undefined) {
      delete (globalThis as { Notification?: unknown }).Notification;
    } else {
      Object.defineProperty(globalThis, "Notification", {
        value: originalNotification,
        configurable: true,
        writable: true,
      });
    }
  });

  it("memasang judul berprogres dan mengembalikannya saat aktif kosong", async () => {
    let call = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      call += 1;
      if (call === 1) {
        return jsonResponse({
          active: [
            {
              id: "a",
              title: "Video A",
              status: "processing",
              stage: "moments",
              progress: 0.42,
              progress_detail: null,
              started_at: null,
            },
          ],
          recent: [],
        });
      }
      return jsonResponse({ active: [], recent: [] });
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderObserver(client);

    await waitFor(() => expect(document.title).toBe("42% Momen - Kliplah"));
    await client.invalidateQueries({ queryKey: ["projects", "activity"] });
    await waitFor(() => expect(document.title).toBe(BASE_TITLE));
  });

  it("data pertama tidak memicu pemberitahuan", async () => {
    hidden = true;
    writeNotifyEnabled(true);
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      jsonResponse({
        active: [],
        recent: [{ id: "a", title: "Video A", status: "ready", updated_at: "2026-12-09T12:00:00Z" }],
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderObserver(client);

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(NotificationMock).not.toHaveBeenCalled();
    expect(document.title).toBe(BASE_TITLE);
  });

  it("transisi saat tersembunyi memberi judul Selesai dan pemberitahuan", async () => {
    hidden = true;
    writeNotifyEnabled(true);
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => {});
    let call = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      call += 1;
      if (call === 1) {
        return jsonResponse({
          active: [
            {
              id: "a",
              title: "Video A",
              status: "processing",
              stage: "moments",
              progress: 0.42,
              progress_detail: null,
              started_at: null,
            },
          ],
          recent: [],
        });
      }
      return jsonResponse({
        active: [],
        recent: [{ id: "a", title: "Video A", status: "ready", updated_at: "2026-12-09T12:00:00Z" }],
      });
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { getByTestId } = renderObserver(client);

    await waitFor(() => expect(document.title).toBe("42% Momen - Kliplah"));
    await client.invalidateQueries({ queryKey: ["projects", "activity"] });

    await waitFor(() => expect(document.title).toBe("Selesai · Video A - Kliplah"));
    expect(NotificationMock).toHaveBeenCalledWith("Selesai diproses", { body: "Video A", tag: "a" });

    act(() => {
      lastNotice?.onclick?.();
    });
    expect(focusSpy).toHaveBeenCalled();
    expect(lastNotice?.close).toHaveBeenCalled();
    await waitFor(() => expect(getByTestId("loc").textContent).toBe("/?highlight=a"));
  });

  it("tab terlihat menghapus judul Selesai", async () => {
    hidden = true;
    let call = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      call += 1;
      if (call === 1) {
        return jsonResponse({
          active: [
            {
              id: "a",
              title: "Video A",
              status: "processing",
              stage: "moments",
              progress: 0.42,
              progress_detail: null,
              started_at: null,
            },
          ],
          recent: [],
        });
      }
      return jsonResponse({
        active: [],
        recent: [{ id: "a", title: "Video A", status: "ready", updated_at: "2026-12-09T12:00:00Z" }],
      });
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderObserver(client);

    await waitFor(() => expect(document.title).toBe("42% Momen - Kliplah"));
    await client.invalidateQueries({ queryKey: ["projects", "activity"] });
    await waitFor(() => expect(document.title).toBe("Selesai · Video A - Kliplah"));

    act(() => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(document.title).toBe(BASE_TITLE));
  });

  it("tanpa pemberitahuan bila sakelar mati atau tab terlihat", async () => {
    hidden = false;
    writeNotifyEnabled(true);
    let call = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      call += 1;
      if (call === 1) {
        return jsonResponse({
          active: [
            {
              id: "a",
              title: "Video A",
              status: "processing",
              stage: "moments",
              progress: 0.42,
              progress_detail: null,
              started_at: null,
            },
          ],
          recent: [],
        });
      }
      return jsonResponse({
        active: [],
        recent: [{ id: "a", title: "Video A", status: "ready", updated_at: "2026-12-09T12:00:00Z" }],
      });
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderObserver(client);

    await waitFor(() => expect(document.title).toBe("42% Momen - Kliplah"));
    await client.invalidateQueries({ queryKey: ["projects", "activity"] });
    await waitFor(() => expect(document.title).toBe(BASE_TITLE));
    expect(NotificationMock).not.toHaveBeenCalled();
  });

  it("galat jaringan mengembalikan judul asli", async () => {
    let call = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      call += 1;
      if (call === 1) {
        return jsonResponse({
          active: [
            {
              id: "a",
              title: "Video A",
              status: "processing",
              stage: "moments",
              progress: 0.42,
              progress_detail: null,
              started_at: null,
            },
          ],
          recent: [],
        });
      }
      return Promise.reject(new Error("network down"));
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderObserver(client);

    await waitFor(() => expect(document.title).toBe("42% Momen - Kliplah"));
    await client.invalidateQueries({ queryKey: ["projects", "activity"] });
    await waitFor(() => expect(document.title).toBe(BASE_TITLE));
  });
});
