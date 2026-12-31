import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "../components/ConfirmDialog";

function DialogHarness({
  onConfirm,
  onCloseSpy,
}: {
  onConfirm: () => void;
  onCloseSpy?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Buka dialog
      </button>
      <ConfirmDialog
        open={open}
        title="Batalkan pemrosesan?"
        body="Unduhan dan tahap yang sedang berjalan dihentikan."
        confirmLabel="Ya, batalkan"
        cancelLabel="Kembali"
        onConfirm={onConfirm}
        onClose={() => {
          onCloseSpy?.();
          setOpen(false);
        }}
      />
    </div>
  );
}

describe("ConfirmDialog", () => {
  it("opens dialog with focus on Kembali; Esc closes and restores focus without calling onConfirm", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCloseSpy = vi.fn();
    render(<DialogHarness onConfirm={onConfirm} onCloseSpy={onCloseSpy} />);

    const trigger = screen.getByRole("button", { name: "Buka dialog" });
    await user.click(trigger);

    const cancelBtn = screen.getByRole("button", { name: "Kembali" });
    expect(document.activeElement).toBe(cancelBtn);

    await user.keyboard("{Escape}");
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it("calls onConfirm when confirm button is clicked", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<DialogHarness onConfirm={onConfirm} />);

    await user.click(screen.getByRole("button", { name: "Buka dialog" }));
    await user.click(screen.getByRole("button", { name: "Ya, batalkan" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("confirmDisabled turns off only the confirm button", () => {
    render(
      <ConfirmDialog
        open
        title="Judul"
        body="Isi"
        confirmLabel="Pakai"
        cancelLabel="Batal"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
        confirmDisabled
      />,
    );
    expect(screen.getByRole("button", { name: "Pakai" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Batal" })).toBeEnabled();
  });

  it("gives focus back when it is removed while open", async () => {
    const user = userEvent.setup();
    function Removed() {
      const [shown, setShown] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setShown(true)}>
            Buka dialog
          </button>
          {shown ? (
            <ConfirmDialog
              open
              title="Judul"
              body="Isi"
              confirmLabel="Pakai"
              cancelLabel="Batal"
              onConfirm={vi.fn()}
              onClose={() => setShown(false)}
            />
          ) : null}
        </div>
      );
    }
    render(<Removed />);
    await user.click(screen.getByRole("button", { name: "Buka dialog" }));
    await user.click(screen.getByRole("button", { name: "Batal" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Buka dialog" }));
  });
});
