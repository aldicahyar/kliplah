import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSoundCatalog } from "../editor/audio/useSoundCatalog";

describe("useSoundCatalog", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("combines builtin sfx, music, and uploaded sfx including hidden items", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/api/system/sfx")) {
          return new Response(
            JSON.stringify({
              sfx: [
                {
                  id: "whoosh",
                  label: "Whoosh",
                  duration_sec: 0.5,
                  file_url: "/api/system/sfx/whoosh.flac",
                  author: "BSB",
                  license: "CC0",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("type=music")) {
          return new Response(
            JSON.stringify({
              assets: [
                {
                  id: "m1",
                  type: "music",
                  url: "/api/assets/m1",
                  name: "Lagu Satu",
                  duration_sec: 12.5,
                  hidden: false,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("type=sfx")) {
          return new Response(
            JSON.stringify({
              assets: [
                {
                  id: "u1",
                  type: "sfx",
                  url: "/api/assets/u1",
                  name: "Tepuk",
                  duration_sec: 1.2,
                  hidden: true,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useSoundCatalog(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.find("builtin:whoosh")?.name).toBe("Whoosh");
    expect(result.current.find("asset:m1")?.kind).toBe("music");
    expect(result.current.find("asset:u1")?.hidden).toBe(true);
  });
});
