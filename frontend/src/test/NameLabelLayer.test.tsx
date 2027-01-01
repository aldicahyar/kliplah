import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { canvasFor } from "../editor/canvas";
import { readNameLabel, type NameSpan } from "../lib/nameLabel";
import { NameLabelLayer } from "../editor/stage/NameLabelLayer";

const CANVAS = canvasFor("9:16");
const SPANS: NameSpan[] = [
  { start: 0, end: 4, person: { name: "Budi", role: "Host" }, region: { x: 0, y: 414, w: 1080, h: 1506 }, isFirst: true },
  { start: 4, end: 8, person: { name: "Rina", role: "" }, region: { x: 0, y: 414, w: 1080, h: 1506 }, isFirst: true },
];

describe("editor/stage/NameLabelLayer", () => {
  it("switches active labels on the exact boundary between spans", () => {
    const style = readNameLabel({ name_label: { look: "krem-merah" } });
    const { rerender } = render(
      <NameLabelLayer spans={SPANS} time={3.999} style={style} minY={489} canvas={CANVAS} />,
    );
    expect(screen.getByText("Budi")).toBeInTheDocument();
    expect(screen.getByText("Host")).toBeInTheDocument();
    expect(screen.queryByText("Rina")).toBeNull();

    rerender(
      <NameLabelLayer spans={SPANS} time={4} style={style} minY={489} canvas={CANVAS} />,
    );
    expect(screen.queryByText("Budi")).toBeNull();
    expect(screen.getByText("Rina")).toBeInTheDocument();
  });

  it("draws accent bar, rounded box, tilt, or shadow for transparent background", () => {
    const barStyle = readNameLabel({ name_label: { look: "krem-merah" } });
    const { container, rerender } = render(
      <NameLabelLayer spans={[SPANS[0]]} time={1} style={barStyle} minY={489} canvas={CANVAS} />,
    );
    expect(container.querySelector('[data-name-part="bar"]')).not.toBeNull();
    expect(container.querySelector('[data-name-part="box"]')).not.toBeNull();

    const clearStyle = readNameLabel({ name_label: { look: "hitam-oranye" } });
    rerender(
      <NameLabelLayer spans={[SPANS[0]]} time={1} style={clearStyle} minY={489} canvas={CANVAS} />,
    );
    expect(container.querySelector('[data-name-part="box"]')).toBeNull();
    expect(container.querySelector("feDropShadow")).not.toBeNull();

    const tilted = readNameLabel({ name_label: { look: "kuning-komik" } });
    rerender(
      <NameLabelLayer spans={[SPANS[0]]} time={1} style={tilted} minY={489} canvas={CANVAS} />,
    );
    const group = container.querySelector('[data-stage-key="nameLabel"]');
    expect(group?.getAttribute("transform")).toContain("rotate(-2 ");
  });

  it("clamps dragging inside the person's region and disables drag when not interactive", () => {
    const style = readNameLabel({ name_label: { look: "krem-merah" } });
    const onDrag = vi.fn();
    const { container, rerender } = render(
      <NameLabelLayer
        spans={[SPANS[0]]}
        time={1}
        style={style}
        minY={489}
        canvas={CANVAS}
        selected={true}
        interactive={true}
        onDrag={onDrag}
      />,
    );
    const svg = screen.getByTestId("name-label-layer");
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
    const group = container.querySelector('[data-stage-key="nameLabel"]');
    if (!group) throw new Error("Missing nameLabel group");

    fireEvent(group, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 200 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: -400, clientY: -200 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: -400, clientY: -200 }));
    expect(onDrag).toHaveBeenCalled();
    const last = onDrag.mock.calls[onDrag.mock.calls.length - 1];
    expect(last[0]).toBe(0);
    expect(last[1]).toBe(0);
    expect(last[2]).toBe(true);

    onDrag.mockClear();
    rerender(
      <NameLabelLayer
        spans={[SPANS[0]]}
        time={1}
        style={style}
        minY={489}
        canvas={CANVAS}
        interactive={false}
        onDrag={onDrag}
      />,
    );
    const lockedGroup = container.querySelector('[data-stage-key="nameLabel"]');
    if (!lockedGroup) throw new Error("Missing locked group");
    fireEvent(lockedGroup, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 200 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 120, clientY: 250 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 120, clientY: 250 }));
    expect(onDrag).not.toHaveBeenCalled();
  });
});
