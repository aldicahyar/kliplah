import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { StrictMode, type ReactElement, type ReactNode } from "react";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import { VersionDeleteProvider } from "../components/clipGroup/VersionDeleteProvider";
import { NoticeProvider } from "../components/notice/NoticeProvider";

export function makeGroupMembers(
  items: Array<{ id: string; aspect: string; status?: string }>,
) {
  return items.map((item) => ({
    id: item.id,
    aspect: item.aspect,
    status: item.status ?? "ready",
  }));
}

export function makeVersionClip(
  id: string,
  primaryId: string,
  members: ReturnType<typeof makeGroupMembers>,
  overrides: Partial<ClipCrossItem> = {},
): ClipCrossItem {
  return {
    id,
    project_id: "proj-1",
    kind: "single",
    aspect: overrides.aspect ?? "16:9",
    origin: "ai",
    rank: 2,
    score: 80,
    llm_score: 80,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Alasan",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: `Hook ${id}`,
    hook_options: [],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "ready",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-28T10:00:00Z",
    updated_at: "2026-12-28T10:00:00Z",
    duration_sec: 20,
    project_title: "Project",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    group: { primary_id: primaryId, members },
    ...overrides,
  };
}

export function makeVersionListResponse(
  items: ClipCrossItem[],
  overrides: Partial<ClipCrossListResponse> = {},
): ClipCrossListResponse {
  return {
    items,
    total: items.length,
    total_pages: items.length > 0 ? 1 : 0,
    page: 1,
    page_size: 20,
    status_counts: {
      proposed: 0,
      ready: items.length,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    },
    ...overrides,
  };
}

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

export function renderWithVersionDelete(
  ui: ReactElement,
  options?: { queryClient?: QueryClient; strict?: boolean },
) {
  const queryClient = options?.queryClient ?? createTestQueryClient();
  const content = (
    <QueryClientProvider client={queryClient}>
      <NoticeProvider>
        <VersionDeleteProvider>{ui}</VersionDeleteProvider>
      </NoticeProvider>
    </QueryClientProvider>
  );
  const Wrapper = ({ children }: { children: ReactNode }) =>
    options?.strict ? <StrictMode>{children}</StrictMode> : <>{children}</>;
  return {
    queryClient,
    ...render(<Wrapper>{content}</Wrapper>),
  };
}
