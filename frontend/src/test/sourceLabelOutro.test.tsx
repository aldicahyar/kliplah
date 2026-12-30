import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ClipEntry } from "../components/ClipEntry";
import { VersionRow } from "../components/clipGroup/VersionRow";
import { isLabelOnOutroCard, type Bumpers } from "../editor/bumper/bumperDoc";
import { SourceLibrary } from "../editor/library/SourceLibrary";
import { dragToAction } from "../editor/timelineDrag";
import { CARD, VIDEO } from "./bumperHelpers";
import { YOUTUBE_SOURCE } from "./clipFixtures";
import { makeGroupMembers, makeVersionClip } from "./versionHarness";
import { makeSourceDoc, renderWithApp } from "./sourceLabelHelpers";

const OUTRO_CARD: Bumpers = { intro: null, outro: { ...CARD, preset: "part_dua" } };
const LIMIT = { max_sec: 60, estimated: false, note: "" };
const NOTE = "Belum ada kartu outro, jadi label tampil di akhir klip.";

describe("isLabelOnOutroCard", () => {
  it("takes both the timing and a card", () => {
    expect(isLabelOnOutroCard("outro", OUTRO_CARD)).toBe(true);
    expect(isLabelOnOutroCard("end", OUTRO_CARD)).toBe(false);
    expect(isLabelOnOutroCard("outro", { intro: CARD, outro: VIDEO })).toBe(false);
    expect(isLabelOnOutroCard("outro", null)).toBe(false);
  });
});

describe("choosing the outro card for the label", () => {
  const panel = (timing: string, bumpers: Bumpers | null, dispatch = vi.fn()) => (
    <SourceLibrary
      projectId="proj-1" source={YOUTUBE_SOURCE} doc={makeSourceDoc({ timing }, { bumpers })} projectStyle={{}}
      durationS={12} locked={false} dispatch={dispatch}
    />
  );

  it("is the fourth choice", () => {
    const dispatch = vi.fn();
    renderWithApp(panel("full", OUTRO_CARD, dispatch));
    fireEvent.click(screen.getByRole("button", { name: "Kapan tampil: Sepanjang klip" }));
    const tile = within(screen.getByRole("dialog")).getByRole("radio", { name: /Di kartu outro/ });
    expect(tile).toHaveTextContent("Pindah dari klip ke kartu outro");
    fireEvent.click(tile);
    expect(dispatch).toHaveBeenCalledWith({ type: "setSourceLabel", patch: { timing: "outro", start: null, end: null } });
  });

  it("says where the label is while there is no such card", () => {
    const { rerender } = renderWithApp(panel("outro", null));
    expect(screen.getByRole("button", { name: "Kapan tampil: Di kartu outro" })).toHaveAccessibleDescription(NOTE);
    rerender(panel("outro", OUTRO_CARD));
    expect(screen.queryByText(NOTE)).toBeNull();
    rerender(panel("end", null));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("dragging its block in the clip gives it a time of its own", () => {
    const doc = makeSourceDoc({ timing: "outro" });
    const ctx = { duration: 12, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
    const result = dragToAction({ lane: "sumber", blockKind: "source", id: "source", kind: "move" }, -4, doc, ctx, { points: [], pxPerSec: 10, enabled: false });
    expect(result?.action).toEqual({ type: "setSourceLabel", patch: { timing: "custom", start: 5, end: 8 } });
  });
});

describe("the length in lists of clips", () => {
  const members = makeGroupMembers([{ id: "p", aspect: "9:16", status: "ready" }]);
  const clip = (bumpers: Bumpers | null) => ({ ...makeVersionClip("p", "p", members), duration_sec: 58, bumpers });
  const entry = (bumpers: Bumpers | null) => (
    <QueryClientProvider client={new QueryClient()}>
      <ClipEntry
        variant="lead" clip={clip(bumpers)} selected={false} onToggleSelect={() => {}}
        platformLimits={{ tiktok: LIMIT, reels: LIMIT, shorts: LIMIT }}
      />
    </QueryClientProvider>
  );
  const row = (bumpers: Bumpers | null) => (
    <VersionRow clip={clip(bumpers)} primary={clip(null)} selected={false} onToggleSelect={() => {}} />
  );
  const both = { ...OUTRO_CARD, intro: { ...CARD, duration: 2.5 } };

  it.each([["ClipEntry", entry], ["VersionRow", row]])("%s tells the total only with bumpers", (_name, show) => {
    const { rerender } = render(show(null));
    expect(screen.getAllByText("58 dtk").length).toBeGreaterThan(0);
    expect(screen.queryByText(/dengan bumper/)).toBeNull();
    rerender(show(both));
    expect(screen.getByText("1m 3d dengan bumper")).toBeInTheDocument();
  });

  it("the limit of a platform is about the finished video", () => {
    const { rerender } = render(entry(null));
    expect(screen.queryByText(/MELEBIHI BATAS/)).toBeNull();
    rerender(entry(both));
    expect(screen.getByText(/MELEBIHI BATAS/)).toBeInTheDocument();
  });
});
