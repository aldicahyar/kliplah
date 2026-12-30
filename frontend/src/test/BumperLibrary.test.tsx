import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD, TEASER, VIDEO } from "./bumperHelpers";
import { bumperServer, openBumpers } from "./bumperPanel";
import { advance, button, press, queryButton } from "./coverHelpers";

let server: ReturnType<typeof bumperServer>;
const kinds = () => within(screen.getByRole("group", { name: "Jenis bumper" })).getAllByRole("button").map((b) => b.textContent);
const slide = (name: string, value: number) => {
  fireEvent.change(screen.getByRole("slider", { name }), { target: { value: String(value) } });
  fireEvent.blur(screen.getByRole("slider", { name }));
};

beforeEach(() => {
  vi.useFakeTimers();
  server = bumperServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("opening the menu", () => {
  it("changes nothing and asks for nothing to be made", async () => {
    const { log } = await openBumpers();
    await advance(10_000);
    expect(log).toMatchObject({ bumpers: null, steps: 0 });
    expect(server.posts).toEqual([]);
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("is only for clips from one project", async () => {
    await openBumpers({ projectId: null });
    expect(screen.getByText("Bumper hanya bisa dipasang di klip dari satu project.")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("is switched off while the clip is locked", async () => {
    await openBumpers({ bumpers: { intro: CARD, outro: null }, locked: true });
    for (const control of [...screen.getAllByRole("button"), ...screen.getAllByRole("slider"), ...screen.getAllByRole("textbox")]) {
      expect(control).toBeDisabled();
    }
  });
});

describe("intro and outro", () => {
  it("say what they hold", async () => {
    const { undoTo } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    expect(button("Intro: Foto Penuh")).toHaveAttribute("aria-pressed", "true");
    expect(button("Outro: Tidak ada")).toHaveAttribute("aria-pressed", "false");
    undoTo({ intro: TEASER, outro: VIDEO });
    expect(button("Intro: Cuplikan")).toBeInTheDocument();
    expect(button("Outro: Video")).toBeInTheDocument();
  });

  it("offer the kinds that fit", async () => {
    await openBumpers();
    expect(kinds()).toEqual(["Tidak ada", "Kartu", "Video", "Cuplikan"]);
    expect(button("Tidak ada")).toHaveAttribute("aria-pressed", "true");
    await press("Outro: Tidak ada");
    expect(kinds()).toEqual(["Tidak ada", "Kartu", "Video"]);
  });
});

describe("the kind", () => {
  it("can be looked at without changing the clip", async () => {
    const { log } = await openBumpers({ bumpers: { intro: VIDEO, outro: null } });
    await press("Kartu");
    expect(button("Kartu")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("radiogroup", { name: "Preset kartu" })).toBeInTheDocument();
    expect(log).toMatchObject({ bumpers: { intro: VIDEO }, steps: 0 });
  });

  it("is removed in one step, and brought back as it was", async () => {
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: VIDEO } });
    await press("Tidak ada");
    expect(log).toMatchObject({ bumpers: { intro: null, outro: VIDEO }, steps: 1 });
    await press("Kartu");
    expect(log).toMatchObject({ bumpers: { intro: CARD, outro: VIDEO }, steps: 2 });
  });

  it.each([
    ["choosing it again", async () => press("Kartu")],
    ["Undo", async (panel: Awaited<ReturnType<typeof openBumpers>>) => panel.undoTo({ intro: CARD, outro: null })],
  ])("shows the card that came back by %s, not what was looked at before", async (_name, bringBack) => {
    const panel = await openBumpers({ bumpers: { intro: CARD, outro: null }, playerTime: 3 });
    await press("Cuplikan");
    await press("Mulai dari posisi pemutar");
    await bringBack(panel);
    expect(panel.log.bumpers?.intro).toEqual(CARD);
    expect(button("Kartu")).toHaveAttribute("aria-pressed", "true");
  });

  it("follows the document again after Undo", async () => {
    const { undoTo } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    await press("Video");
    expect(button("Video")).toHaveAttribute("aria-pressed", "true");
    undoTo({ intro: TEASER, outro: null });
    expect(button("Cuplikan")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("length and transition", () => {
  it.each([["intro", CARD, "3"], ["outro", { ...CARD, preset: "part_dua", duration: 3 }, "5"]] as const)(
    "of a card in the %s", async (position, card, longest) => {
      const { log } = await openBumpers({ position, bumpers: { intro: null, outro: null, [position]: card } });
      const slider = screen.getByRole("slider", { name: "Durasi" });
      expect(slider).toHaveAttribute("min", "1");
      expect(slider).toHaveAttribute("max", longest);
      expect(slider).toHaveAttribute("step", "0.1");
      slide("Durasi", 1.3);
      expect(log.bumpers?.[position]).toMatchObject({ duration: 1.3 });
      expect(log.steps).toBe(1);
      await press("Potong");
      expect(log.bumpers?.[position]).toMatchObject({ transition: "potong" });
      expect(button("Potong")).toHaveAttribute("aria-pressed", "true");
    });

  it("cannot be longer than the video, and moves the cut along", async () => {
    server.videos = [{ ...server.videos[0], duration_sec: 2.56 }];
    const { log } = await openBumpers({ bumpers: { intro: { ...VIDEO, duration: 1, trim_start: 1.4 }, outro: null } });
    expect(screen.getByRole("slider", { name: "Durasi" })).toHaveAttribute("max", "2.5");
    slide("Durasi", 2);
    expect(log.bumpers?.intro).toMatchObject({ duration: 2, trim_start: 0.56 });
    expect(log.steps).toBe(1);
  });

  it("a teaser is not longer than the clip", async () => {
    await openBumpers({ bumpers: { intro: { ...TEASER, duration: 1.2 }, outro: null }, pieces: [{ project_id: "p1", start: 10, end: 11.7 }] });
    expect(screen.getByRole("slider", { name: "Durasi" })).toHaveAttribute("max", "1.7");
  });

  it("are not there before something is chosen", async () => {
    await openBumpers();
    await press("Video");
    expect(screen.queryByRole("slider", { name: "Durasi" })).toBeNull();
    expect(queryButton("Memudar")).toBeNull();
  });
});

describe("the source label", () => {
  const style = { source_label: { timing: "outro" } };
  const note = "Belum ada kartu outro, jadi label tampil di akhir klip.";

  it("warns while there is no outro card to put it on", async () => {
    const { undoTo } = await openBumpers({ style, sourceLabelOn: true, position: "outro" });
    expect(screen.getByText(note)).toBeInTheDocument();
    undoTo({ intro: null, outro: { ...CARD, preset: "part_dua" } });
    expect(screen.queryByText(note)).toBeNull();
    undoTo({ intro: null, outro: VIDEO });
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it("does not warn when it is off or shown at another time", async () => {
    await openBumpers({ style, sourceLabelOn: false, position: "outro" });
    expect(screen.queryByText(note)).toBeNull();
  });
});
