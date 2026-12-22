import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MonitorVolume } from "../editor/stage/MonitorVolume";

describe("MonitorVolume", () => {
  it("renders monitor label, mute toggle button, and writes shared prefs keeping rate", () => {
    const onUpdate = vi.fn();
    const { rerender } = render(
      <MonitorVolume prefs={{ volume: 0.8, muted: false, rate: 2 }} onUpdate={onUpdate} />,
    );
    expect(screen.getByText("Volume dengar (tidak ikut ke video)")).toBeInTheDocument();
    const muteBtn = screen.getByRole("button", { name: "Bisukan" });
    fireEvent.click(muteBtn);
    expect(onUpdate).toHaveBeenCalledWith({ volume: 0.8, muted: true, rate: 2 });

    const slider = screen.getByRole("slider", { name: "Volume dengar (tidak ikut ke video)" });
    fireEvent.change(slider, { target: { value: "50" } });
    expect(onUpdate).toHaveBeenCalledWith({ volume: 0.5, muted: false, rate: 2 });

    rerender(<MonitorVolume prefs={{ volume: 0.5, muted: true, rate: 2 }} onUpdate={onUpdate} />);
    expect(screen.getByRole("button", { name: "Bunyikan" })).toBeInTheDocument();
  });
});
