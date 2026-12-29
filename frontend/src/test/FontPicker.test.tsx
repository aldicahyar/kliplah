import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FontOption } from "../api/system";
import {
  FontPickerButton,
  selectableFontFamilies,
  type FontPickerOption,
} from "../editor/picker/FontPicker";

const SAMPLE_OPTIONS: FontPickerOption[] = [
  { value: "Montserrat ExtraBold", label: "Montserrat ExtraBold", previewFamily: "Montserrat ExtraBold" },
  { value: "Poppins Black", label: "Poppins Black", previewFamily: "Poppins Black" },
  { value: "Anton", label: "Anton", previewFamily: "Anton" },
  { value: "Bebas Neue", label: "Bebas Neue", previewFamily: "Bebas Neue" },
  { value: "Archivo Black", label: "Archivo Black", previewFamily: "Archivo Black" },
  { value: "Rubik Bold", label: "Rubik Bold", previewFamily: "Rubik Bold" },
];

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("selectableFontFamilies", () => {
  it("keeps non-fallback entries and drops fallback entries", () => {
    const fonts: FontOption[] = [
      { family: "Montserrat ExtraBold", file: "Montserrat-ExtraBold.ttf", file_url: "/f/m", fallback: false },
      { family: "Poppins", file: "Poppins.ttf", file_url: "/f/p" },
      { family: "Noto Sans JP", file: "NotoSansJP-Bold.ttf", file_url: "/f/j", fallback: true },
    ];
    expect(selectableFontFamilies(fonts)).toEqual(["Montserrat ExtraBold", "Poppins"]);
    expect(selectableFontFamilies(undefined)).toEqual([]);
  });
});

describe("FontPickerButton", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows active value on trigger, honors valueLabel, forwards aria-describedby, and preserves unknown saved value", () => {
    const { rerender } = renderWithQuery(
      <>
        <FontPickerButton
          label="Jenis huruf"
          description="Pilih huruf"
          options={SAMPLE_OPTIONS}
          value="Legacy Font"
          disabled={false}
          ariaDescribedBy="font-hint"
          onPick={vi.fn()}
        />
        <p id="font-hint">Keterangan</p>
      </>,
    );

    const trigger = screen.getByRole("button", { name: "Jenis huruf: Legacy Font" });
    expect(trigger).toHaveAccessibleDescription("Keterangan");
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <FontPickerButton
          label="Jenis huruf"
          description="Pilih huruf"
          options={SAMPLE_OPTIONS}
          value="Legacy Font"
          valueLabel="Huruf lama"
          disabled={false}
          onPick={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Jenis huruf: Huruf lama" })).toBeInTheDocument();
  });

  it("opens 3-column dialog with static keyword previews and picks a different font", () => {
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const onPick = vi.fn();

    renderWithQuery(
      <FontPickerButton
        label="Jenis huruf"
        title="Pilih jenis huruf"
        description="Dipakai untuk subtitel, hook, dan label."
        options={SAMPLE_OPTIONS}
        value="Montserrat ExtraBold"
        disabled={false}
        onPick={onPick}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Jenis huruf: Montserrat ExtraBold" });
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Pilih jenis huruf" });
    const group = within(dialog).getByRole("radiogroup", { name: "Pilih jenis huruf" });
    const tiles = within(group).getAllByRole("radio");
    expect(tiles).toHaveLength(SAMPLE_OPTIONS.length);
    expect(tiles[0]).toHaveAttribute("aria-checked", "true");
    expect(tiles[1]).toHaveAttribute("aria-checked", "false");
    expect(tiles[0]).toHaveTextContent("Fokus");
    expect(tiles[0]).toHaveTextContent("Montserrat ExtraBold");
    const previewSpan = tiles[1].querySelector(".font-picker-keyword");
    expect(previewSpan).toHaveStyle({ fontFamily: "Poppins Black" });
    expect(rafSpy).not.toHaveBeenCalled();

    fireEvent.click(tiles[1]);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("Poppins Black");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes without calling onPick when clicking the already selected font", () => {
    const onPick = vi.fn();
    renderWithQuery(
      <FontPickerButton
        label="Jenis huruf"
        description="Deskripsi"
        options={SAMPLE_OPTIONS}
        value="Anton"
        disabled={false}
        onPick={onPick}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Jenis huruf: Anton" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("radio", { name: "Anton" }));
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("shows status message when options are empty and keeps roving focus valid when options arrive", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (
      options: FontPickerOption[],
      emptyMessage?: string,
      emptyRole?: "status" | "alert",
    ) => (
      <QueryClientProvider client={qc}>
        <FontPickerButton
          label="Jenis huruf"
          description="Deskripsi"
          options={options}
          value="Anton"
          emptyMessage={emptyMessage}
          emptyRole={emptyRole}
          disabled={false}
          onPick={vi.fn()}
        />
      </QueryClientProvider>
    );

    const { rerender } = render(wrap([], "Daftar huruf gagal dimuat.", "alert"));
    fireEvent.click(screen.getByRole("button", { name: "Jenis huruf: Anton" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Daftar huruf gagal dimuat.");

    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "End" });
    rerender(wrap(SAMPLE_OPTIONS));
    const radios = screen.getAllByRole("radio");
    expect(radios.some((el) => el.getAttribute("tabindex") === "0")).toBe(true);
  });

  it("reads 2-column CSS layout during ArrowDown navigation", () => {
    renderWithQuery(
      <FontPickerButton
        label="Jenis huruf"
        description="Deskripsi"
        options={SAMPLE_OPTIONS}
        value="Montserrat ExtraBold"
        disabled={false}
        onPick={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Jenis huruf: Montserrat ExtraBold" }));
    const group = screen.getByRole("radiogroup");
    const origGetComputedStyle = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const style = origGetComputedStyle(el, pseudo);
      if (el === group) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === "gridTemplateColumns") return "140px 140px";
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }
      return style;
    });

    const tiles = within(group).getAllByRole("radio");
    fireEvent.keyDown(group, { key: "ArrowDown" });
    expect(tiles[2]).toHaveFocus();
  });

  it("applies highlight styling only to non-empty options when highlightPreview is enabled", () => {
    const options: FontPickerOption[] = [
      { value: "", label: "Sama dengan huruf utama", previewFamily: "Montserrat ExtraBold" },
      { value: "Lilita One", label: "Lilita One", previewFamily: "Lilita One" },
    ];
    renderWithQuery(
      <FontPickerButton
        label="Huruf kata aktif"
        description="Khusus kata aktif"
        options={options}
        value=""
        highlightPreview
        disabled={false}
        onPick={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Huruf kata aktif: Sama dengan huruf utama" }));
    const sameKeyword = screen.getByRole("radio", { name: "Sama dengan huruf utama" }).querySelector(".font-picker-keyword");
    const activeKeyword = screen.getByRole("radio", { name: "Lilita One" }).querySelector(".font-picker-keyword");
    expect(sameKeyword).not.toHaveClass("is-highlight");
    expect(activeKeyword).toHaveClass("is-highlight");
  });

  it("supports 3-column arrow/Home/End navigation and restores focus on Escape", () => {
    renderWithQuery(
      <FontPickerButton
        label="Jenis huruf"
        description="Deskripsi"
        options={SAMPLE_OPTIONS}
        value="Montserrat ExtraBold"
        disabled={false}
        onPick={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Jenis huruf: Montserrat ExtraBold" });
    trigger.focus();
    fireEvent.click(trigger);

    const group = screen.getByRole("radiogroup");
    const tiles = within(group).getAllByRole("radio");
    expect(tiles[0]).toHaveFocus();

    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(tiles[1]).toHaveFocus();
    fireEvent.keyDown(group, { key: "ArrowDown" });
    expect(tiles[4]).toHaveFocus();
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    expect(tiles[3]).toHaveFocus();
    fireEvent.keyDown(group, { key: "ArrowUp" });
    expect(tiles[0]).toHaveFocus();
    fireEvent.keyDown(group, { key: "End" });
    expect(tiles[5]).toHaveFocus();
    fireEvent.keyDown(group, { key: "Home" });
    expect(tiles[0]).toHaveFocus();

    const dialog = screen.getByRole("dialog");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("closes immediately when disabled flips true and stays closed when re-enabled", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (disabled: boolean) => (
      <QueryClientProvider client={qc}>
        <FontPickerButton
          label="Jenis huruf"
          description="Deskripsi"
          options={SAMPLE_OPTIONS}
          value="Montserrat ExtraBold"
          disabled={disabled}
          onPick={vi.fn()}
        />
      </QueryClientProvider>
    );

    const { rerender } = render(wrap(false));
    fireEvent.click(screen.getByRole("button", { name: "Jenis huruf: Montserrat ExtraBold" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    act(() => {
      rerender(wrap(true));
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      rerender(wrap(false));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
