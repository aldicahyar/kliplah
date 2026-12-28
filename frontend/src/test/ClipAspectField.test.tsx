import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ClipAspectField } from "../components/ClipAspectField";
import { CANVASES } from "../editor/canvas";

describe("components/ClipAspectField", () => {
  it("renders 8 radio options with shape, name, and note inside Rasio awal klip", () => {
    const onChange = vi.fn();
    render(<ClipAspectField value="9:16" onChange={onChange} />);

    const group = screen.getByRole("radiogroup", { name: "Rasio awal klip" });
    expect(group).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(CANVASES.length);

    CANVASES.forEach((canvas, idx) => {
      const labelEl = radios[idx].closest("label");
      expect(labelEl).toHaveTextContent(canvas.id);
      expect(labelEl).toHaveTextContent(canvas.note);
      expect(labelEl?.querySelector("img")).toBeNull();
    });
    expect(radios[0]).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: /16:9/ }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("16:9");
  });

  it("disables all options when disabled is true", () => {
    render(<ClipAspectField value="1:1" onChange={vi.fn()} disabled />);
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toBeDisabled();
    }
  });
});
