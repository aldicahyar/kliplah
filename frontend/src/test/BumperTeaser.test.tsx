import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEASER } from "./bumperHelpers";
import { bumperServer, openBumpers } from "./bumperPanel";
import { button, press } from "./coverHelpers";

const CUT = [{ project_id: "p1", start: 10, end: 20 }, { project_id: "p1", start: 50, end: 60 }];
const WITH_TEASER = { bumpers: { intro: TEASER, outro: null } };

beforeEach(() => {
  vi.useFakeTimers();
  bumperServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a teaser", () => {
  it("starts where the player is, also after a cut", async () => {
    const { log } = await openBumpers({ pieces: CUT, playerTime: 12.3456 });
    await press("Cuplikan");
    expect(log.bumpers).toBeNull();
    await press("Mulai dari posisi pemutar");
    expect(log).toMatchObject({
      bumpers: { intro: { kind: "cuplikan", project_id: "p1", source_t: 52.346, duration: 2, transition: "fade" } }, steps: 1,
    });
  });

  it("is moved with the slider", async () => {
    const { log } = await openBumpers({ ...WITH_TEASER, pieces: CUT });
    const slider = screen.getByRole("slider", { name: "Mulai cuplikan" });
    expect(slider).toHaveValue("5");
    expect(slider).toHaveAttribute("max", "18");
    fireEvent.change(slider, { target: { value: "11" } });
    fireEvent.blur(slider);
    expect(log).toMatchObject({ bumpers: { intro: { source_t: 51 } }, steps: 1 });
  });

  it("is played in the clip and stops at its end", async () => {
    const { log, change } = await openBumpers({ ...WITH_TEASER, playerTime: 25 });
    await press("Putar cuplikan");
    expect(log.playFrom).toHaveBeenCalledWith(5);
    await change({ playing: true, playerTime: 25 }); // the player has not got there yet
    await change({ playing: true, playerTime: 5.1 });
    await change({ playing: true, playerTime: 6.9 });
    expect(log.pause).not.toHaveBeenCalled();
    await change({ playing: true, playerTime: 7.02 });
    expect(log.pause).toHaveBeenCalledTimes(1);
    await change({ playing: true, playerTime: 8 });
    expect(log.pause).toHaveBeenCalledTimes(1);
  });

  it("does not stop the clip when the user went on by themselves", async () => {
    const { log, change } = await openBumpers(WITH_TEASER);
    await press("Putar cuplikan");
    await change({ playing: true, playerTime: 5.1 });
    await change({ playing: false, playerTime: 5.5 });
    await change({ playing: true, playerTime: 5.5 });
    await change({ playing: true, playerTime: 7.5 });
    expect(log.pause).not.toHaveBeenCalled();
  });

  it("does not stop the clip after a jump to another moment", async () => {
    const { log, change } = await openBumpers(WITH_TEASER);
    await press("Putar cuplikan");
    await change({ playing: true, playerTime: 5.1 });
    await change({ playing: true, playerTime: 20 });
    await change({ playing: true, playerTime: 20.1 });
    expect(log.pause).not.toHaveBeenCalled();
  });

  it("says when its moment was trimmed away", async () => {
    await openBumpers({ ...WITH_TEASER, pieces: [{ project_id: "p1", start: 20, end: 40 }] });
    expect(screen.getByText("Momen cuplikan sudah terpangkas dari klip. Pilih lagi.")).toBeInTheDocument();
    expect(button("Putar cuplikan")).toBeDisabled();
    expect(button("Mulai dari posisi pemutar")).toBeEnabled();
  });

  it("cannot be made from a clip shorter than the shortest intro", async () => {
    await openBumpers({ pieces: [{ project_id: "p1", start: 10, end: 10.9 }] });
    expect(button("Cuplikan")).toBeDisabled();
    expect(button("Cuplikan")).toHaveAccessibleDescription("Klip terlalu pendek untuk cuplikan.");
  });
});
