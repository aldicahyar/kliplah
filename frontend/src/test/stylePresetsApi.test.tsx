import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useStylePresets } from "../api/system";

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("useStylePresets reads the preset list from the system catalog", async () => {
  const presets = [{ id: "a", name: "A", description: "Uji.", style: { font_family: "Anton" } }];
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify({ presets }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useStylePresets(), { wrapper });
  await waitFor(() => expect(result.current.data).toEqual(presets));
  expect(fetchMock).toHaveBeenCalledWith("/api/system/style-presets", expect.anything());
});
