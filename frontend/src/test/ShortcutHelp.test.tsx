import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ShortcutHelp } from "../components/ShortcutHelp";
import { REVIEW_SHORTCUT_GROUPS, reviewFootnote } from "../lib/reviewShortcuts";

describe("ShortcutHelp", () => {
  it("formats reviewFootnote identically to the spec", () => {
    expect(reviewFootnote()).toBe(
      "J/K pindah · Spasi putar/jeda · A setuju · X tolak · Z batalkan · ? semua pintasan",
    );
  });

  it("renders every group and key from REVIEW_SHORTCUT_GROUPS", () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Pintasan keyboard" })).toBeInTheDocument();
    for (const group of REVIEW_SHORTCUT_GROUPS) {
      expect(screen.getByRole("heading", { name: group.title })).toBeInTheDocument();
      for (const item of group.items) {
        expect(screen.getByText(item.label)).toBeInTheDocument();
        for (const key of item.keys) {
          expect(screen.getAllByText(key).length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("moves focus in and back", () => {
    const outer = document.createElement("button");
    outer.textContent = "Buka";
    document.body.appendChild(outer);
    outer.focus();
    expect(document.activeElement).toBe(outer);

    const { rerender } = render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "Pintasan keyboard" });
    expect(document.activeElement).toBe(dialog);

    rerender(<ShortcutHelp open={false} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(outer);
    outer.remove();
  });

  it("Tutup calls onClose", () => {
    const onClose = vi.fn();
    render(<ShortcutHelp open onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Tutup" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("includes Sunting group with H and C", () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Sunting" })).toBeInTheDocument();
    expect(screen.getByText("Tulis hook sendiri")).toBeInTheDocument();
    expect(screen.getByText("Buka / tutup caption")).toBeInTheDocument();
    expect(screen.getByText("H")).toBeInTheDocument();
    expect(screen.getByText("C")).toBeInTheDocument();
  });

  it("includes [ shortcut 'Buka/tutup menu samping'", () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    expect(screen.getByText("Buka/tutup menu samping")).toBeInTheDocument();
    expect(screen.getAllByText("[").length).toBeGreaterThan(0);
  });
});
