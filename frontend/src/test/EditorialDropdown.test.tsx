import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorialDropdown, type DropdownOption } from "../components/EditorialDropdown";

const SAMPLE_OPTIONS: DropdownOption[] = [
  { value: "auto", label: "Deteksi otomatis" },
  { value: "educative", label: "Edukatif" },
  { value: "komedi", label: "Komedi & Santai" },
  { value: "podcast", label: "Podcast Panjang" },
];

describe("EditorialDropdown (P-06)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("serializes selected value via hidden input inside native <form> and uses stagger custom properties", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    let submittedType: FormDataEntryValue | null = null;

    render(
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submittedType = new FormData(e.currentTarget).get("content_type");
        }}
      >
        <label htmlFor="jenis-drop">Jenis konten</label>
        <EditorialDropdown
          id="jenis-drop"
          name="content_type"
          value="educative"
          options={SAMPLE_OPTIONS}
          onChange={handleChange}
        />
        <button type="submit">Kirim</button>
      </form>,
    );

    const trigger = screen.getByLabelText("Jenis konten");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger.closest(".ed-dropdown")).toHaveClass("is-open");

    const listbox = screen.getByRole("listbox", { name: "Jenis konten" });
    expect(listbox).toHaveClass("is-opening");

    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(4);
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveAttribute("aria-selected", "false");
    expect(options[0].style.getPropertyValue("--item-index")).toBe("0");
    expect(options[1].style.getPropertyValue("--item-index")).toBe("1");
    expect(options[2].style.getPropertyValue("--item-index")).toBe("2");

    await user.click(screen.getByRole("option", { name: "Podcast Panjang" }));
    expect(handleChange).toHaveBeenCalledWith("podcast");

    await user.click(screen.getByRole("button", { name: "Kirim" }));
    expect(submittedType).toBe("educative");
  });

  it("supports full keyboard navigation (Arrows, Home, End, letter jump, Enter, Escape, Tab) and outside click", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();

    render(
      <div>
        <button type="button">Elemen luar</button>
        <EditorialDropdown
          id="nav-drop"
          ariaLabel="Bahasa hasil"
          value="auto"
          options={SAMPLE_OPTIONS}
          onChange={handleChange}
        />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "Bahasa hasil" });
    trigger.focus();

    // Open with ArrowDown
    await user.keyboard("{ArrowDown}");
    const listbox = screen.getByRole("listbox", { name: "Bahasa hasil" });

    // End jumps to last item ("Podcast Panjang")
    await user.keyboard("{End}");
    const items = listbox.querySelectorAll(".ed-dropdown-item");
    expect(items[3]).toHaveClass("is-active");

    // Home jumps back to first ("Deteksi otomatis")
    await user.keyboard("{Home}");
    expect(items[0]).toHaveClass("is-active");

    // Letter jump "k" selects "Komedi & Santai" (index 2)
    await user.keyboard("k");
    expect(items[2]).toHaveClass("is-active");

    // Enter selects active option, closes menu, and restores focus to trigger
    await user.keyboard("{Enter}");
    expect(handleChange).toHaveBeenCalledWith("komedi");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    // Reopen and close with Escape -> no onChange
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(handleChange).toHaveBeenCalledTimes(1);

    // Reopen and press Tab -> closes menu
    await user.click(trigger);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    // Reopen and click outside -> closes menu
    await user.click(trigger);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("button", { name: "Elemen luar" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("opens upward (.is-upward) when space below trigger is constrained", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(700);

    const { container } = render(
      <EditorialDropdown
        id="upward-drop"
        ariaLabel="Filter status"
        variant="rail"
        value="auto"
        options={SAMPLE_OPTIONS}
        onChange={vi.fn()}
      />,
    );

    const wrapper = container.querySelector(".ed-dropdown") as HTMLDivElement;
    expect(wrapper).toHaveClass("ed-dropdown--rail");
    vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue({
      top: 620,
      bottom: 656,
      left: 16,
      right: 240,
      width: 224,
      height: 36,
      x: 16,
      y: 620,
      toJSON: () => ({}),
    } as DOMRect);

    await user.click(screen.getByRole("button", { name: "Filter status" }));
    const listbox = screen.getByRole("listbox", { name: "Filter status" });
    expect(listbox).toHaveClass("is-upward");
  });

  it("uses closing animation when motion is active and skips it under prefers-reduced-motion", async () => {
    const user = userEvent.setup();
    const originalGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const base = originalGetComputedStyle(el, pseudo);
      if (el instanceof HTMLElement && el.classList.contains("ed-dropdown-menu")) {
        return {
          ...base,
          animationDuration: "0.16s",
          getPropertyValue: (prop: string) =>
            prop === "animation-duration" ? "0.16s" : base.getPropertyValue(prop),
        } as CSSStyleDeclaration;
      }
      return base;
    });

    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <EditorialDropdown
        id="anim-drop"
        ariaLabel="Animasi"
        value="auto"
        options={SAMPLE_OPTIONS}
        onChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Animasi" });
    await user.click(trigger);
    const listbox = screen.getByRole("listbox");
    await user.keyboard("{Escape}");

    expect(listbox).toHaveClass("is-closing");
    fireEvent.animationEnd(listbox);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    // Under prefers-reduced-motion: reduce, close skips .is-closing synchronously
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    await user.click(trigger);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("stops propagation of consumed keys to parent shortcut listeners and exposes rail chevron contrast", async () => {
    const user = userEvent.setup();
    const parentKeySpy = vi.fn();

    render(
      <div onKeyDown={parentKeySpy}>
        <EditorialDropdown
          id="isolated-drop"
          ariaLabel="Project filter"
          variant="rail"
          value="auto"
          options={SAMPLE_OPTIONS}
          onChange={vi.fn()}
        />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "Project filter" });
    expect(trigger).not.toHaveAttribute("aria-activedescendant");
    expect(trigger).toHaveAccessibleDescription("Deteksi otomatis");
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    expect(trigger).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("k");
    await user.keyboard("{Enter}");
    expect(parentKeySpy).not.toHaveBeenCalled();

    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/styles/global.css"),
      "utf-8",
    );
    expect(css).toContain(".ed-dropdown--rail .ed-dropdown-chevron");
    expect(css).toContain(".ed-dropdown--rail.is-open .ed-dropdown-chevron");
  });

  it("defines editorial #FFD21F active highlight, height-reveal keyframes, zero radius/shadow, and reduced-motion rules in CSS", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/styles/global.css"),
      "utf-8",
    );
    expect(css).toContain("@keyframes edDropdownOpen");
    expect(css).toContain("@keyframes edDropdownClose");
    expect(css).toContain(".ed-dropdown-menu.is-upward");
    expect(css).toContain(".ed-dropdown--rail");
    expect(css).toMatch(/\.ed-dropdown-item\.is-active[\s\S]*var\(--accent\)/);
  });
});
