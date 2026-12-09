import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HookEditor } from "../components/HookEditor";

describe("HookEditor", () => {
  it("opens input on click or Tulis sendiri, saves on Enter or blur, cancels on Esc without propagating", async () => {
    const user = userEvent.setup();
    const onStartEdit = vi.fn();
    const onCancel = vi.fn();
    const onSave = vi.fn();
    const onPickOption = vi.fn();

    const { rerender } = render(
      <HookEditor
        hookText="Hook awal"
        hookOptions={["Hook awal", "Opsi 2"]}
        edited={true}
        disabled={false}
        error={null}
        editing={false}
        onStartEdit={onStartEdit}
        onCancel={onCancel}
        onSave={onSave}
        onPickOption={onPickOption}
      />,
    );

    expect(screen.getByText("(diubah tangan)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tulis sendiri" }));
    expect(onStartEdit).toHaveBeenCalledTimes(1);

    const parentKeyDown = vi.fn();
    rerender(
      <div onKeyDown={parentKeyDown}>
        <HookEditor
          hookText="Hook awal"
          hookOptions={["Hook awal", "Opsi 2"]}
          edited={false}
          disabled={false}
          error={null}
          editing={true}
          onStartEdit={onStartEdit}
          onCancel={onCancel}
          onSave={onSave}
          onPickOption={onPickOption}
        />
      </div>,
    );

    const input = screen.getByRole("textbox", { name: "Tulis hook sendiri" });
    expect(document.activeElement).toBe(input);
    expect(input).toHaveValue("Hook awal");

    await user.clear(input);
    await user.type(input, "Hook baru");

    await user.type(input, "{Enter}");
    expect(onSave).toHaveBeenCalledWith("Hook baru");

    onSave.mockClear();
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledWith("Hook baru");

    onSave.mockClear();
    parentKeyDown.mockClear();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it("allows picking an AI option", async () => {
    const user = userEvent.setup();
    const onPickOption = vi.fn();
    render(
      <HookEditor
        hookText="Opsi 1"
        hookOptions={["Opsi 1", "Opsi 2"]}
        edited={false}
        disabled={false}
        error={null}
        editing={false}
        onStartEdit={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        onPickOption={onPickOption}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Opsi 2" }));
    expect(onPickOption).toHaveBeenCalledWith("Opsi 2");
  });
});
