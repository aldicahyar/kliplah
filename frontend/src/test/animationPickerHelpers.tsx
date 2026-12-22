import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

/** Samples read the font list, so panels with an open picker need a query client. */
export function renderWithClient(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (child: ReactNode) => (
    <QueryClientProvider client={client}>{child}</QueryClientProvider>
  );
  const view = render(wrap(node));
  return { ...view, rerender: (next: ReactNode) => view.rerender(wrap(next)) };
}

/** `trigger` is the full accessible name: "<control label>: <active choice>". */
export function openPicker(trigger: string): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: trigger }));
  return screen.getByRole("dialog");
}

export function pickAnimation(trigger: string, choice: string): void {
  openPicker(trigger);
  fireEvent.click(screen.getByRole("radio", { name: choice }));
}

export function tileNames(): string[] {
  return screen.getAllByRole("radio").map((tile) => tile.lastElementChild?.textContent ?? "");
}
