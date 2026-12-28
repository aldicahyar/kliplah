import { render, screen, type RenderOptions } from "@testing-library/react";
import type { ReactElement } from "react";
import { NoticeProvider } from "../components/notice/NoticeProvider";

export function renderWithNotices(ui: ReactElement, options?: Omit<RenderOptions, "wrapper">) {
  return render(ui, { ...options, wrapper: NoticeProvider });
}

/** The visible capsule. The same text also sits in the live region, so search inside this. */
export function capsule(): HTMLElement {
  return screen.getByRole("group", { name: "Notifikasi" });
}

export function queryCapsule(): HTMLElement | null {
  return screen.queryByRole("group", { name: "Notifikasi" });
}
