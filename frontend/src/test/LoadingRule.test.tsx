import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LoadingRule } from "../components/LoadingRule";

describe("LoadingRule", () => {
  it("merender role status dengan label sr-only tanpa teks terlihat", () => {
    render(<LoadingRule label="Memuat antrean tinjau" className="custom-rule" />);
    const status = screen.getByRole("status");
    expect(status).toHaveClass("loading-rule", "custom-rule");
    expect(status).toHaveTextContent("Memuat antrean tinjau");
    const srText = screen.getByText("Memuat antrean tinjau");
    expect(srText).toHaveClass("sr-only");
    const track = status.querySelector(".loading-rule-track");
    expect(track).toHaveAttribute("aria-hidden", "true");
    expect(track?.querySelector(".loading-rule-run")).not.toBeNull();
  });
});
