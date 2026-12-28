import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BulkActionBar } from "../components/BulkActionBar";

describe("BulkActionBar", () => {
  it("renders BulkActionBar with region role, count, and action callbacks", () => {
    const onReady = vi.fn();
    const onReject = vi.fn();
    const onClear = vi.fn();

    const { rerender } = render(
      <BulkActionBar
        count={3}
        pending={false}
        onReady={onReady}
        onReject={onReject}
        onClear={onClear}
      />,
    );

    const region = screen.getByRole("region", { name: "Aksi klip terpilih" });
    expect(region).toHaveTextContent("3 dipilih");

    fireEvent.click(screen.getByRole("button", { name: "Setuju" }));
    fireEvent.click(screen.getByRole("button", { name: "Tolak" }));
    fireEvent.click(screen.getByRole("button", { name: "Batal pilih" }));
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onClear).toHaveBeenCalledTimes(1);

    rerender(
      <BulkActionBar
        count={3}
        pending
        onReady={onReady}
        onReject={onReject}
        onClear={onClear}
      />,
    );
    expect(screen.getByRole("button", { name: "Setuju" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tolak" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Batal pilih" })).not.toBeDisabled();
  });
});

describe("V6 CSS uses only defined theme tokens", () => {
  it("dock, shortcut panel, kbd and active player buttons reference tokens that exist in tokens.css", () => {
    const tokens = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf-8");
    const css = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8");
    const defined = new Set([...tokens.matchAll(/(--[\w-]+)\s*:/g), ...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const selectors = [
      ".review-dock",
      ".bulk-action-bar",
      ".shortcut-help",
      ".ed-kbd",
      ".clip-source-controls .btn-outline.is-active",
    ];
    for (const selector of selectors) {
      const start = css.indexOf(`${selector} {`);
      expect(start, selector).toBeGreaterThanOrEqual(0);
      const block = css.slice(start, css.indexOf("}", start));
      const used = [...(block ?? "").matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
      for (const name of used) {
        expect(defined.has(name), `${selector} memakai ${name}`).toBe(true);
      }
    }
  });
});
