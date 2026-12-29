import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CaptionEditor } from "../components/CaptionEditor";

const CAPTIONS = {
  tiktok: { title: "Judul TikTok", caption: "Isi TikTok", hashtags: ["#tiktok"] },
  reels: { title: "Judul Reels", caption: "Isi Reels", hashtags: ["#reels"] },
  shorts: { title: "Judul Shorts", caption: "Isi Shorts", hashtags: ["#shorts"] },
};

describe("CaptionEditor", () => {
  it("renders compact closed row and opens platform fields", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const onSave = vi.fn();

    const { rerender } = render(
      <CaptionEditor
        captions={CAPTIONS}
        editedFields={["captions.tiktok.title"]}
        open={false}
        onToggle={onToggle}
        onSave={onSave}
        error={null}
      />,
    );

    expect(screen.getByText("CAPTION")).toBeInTheDocument();
    expect(screen.getByText("TIKTOK · REELS · SHORTS")).toBeInTheDocument();
    expect(screen.queryByLabelText("Judul")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Buka" }));
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <CaptionEditor
        captions={CAPTIONS}
        editedFields={["captions.tiktok.title"]}
        open={true}
        onToggle={onToggle}
        onSave={onSave}
        error={null}
      />,
    );

    expect(screen.getByText("(diubah tangan)")).toBeInTheDocument();
    const titleInput = screen.getByLabelText("Judul");
    expect(titleInput).toHaveValue("Judul TikTok");
    expect(titleInput).toHaveAttribute(
      "placeholder",
      "Kosongkan untuk diisi AI saat buat ulang",
    );

    // Blur without change does not save
    fireEvent.blur(titleInput);
    expect(onSave).not.toHaveBeenCalled();

    // Blur with > 80 chars shows soft warning and still saves
    const longTitle = "a".repeat(85);
    await user.clear(titleInput);
    await user.type(titleInput, longTitle);
    expect(screen.getByText(/85/)).toBeInTheDocument();
    fireEvent.blur(titleInput);
    expect(onSave).toHaveBeenCalledWith("tiktok", "title", longTitle);

    // Switch platform and edit hashtags
    await user.click(screen.getByRole("button", { name: "REELS" }));
    const hashtagInput = screen.getByLabelText("Hashtag");
    expect(hashtagInput).toHaveValue("#reels");
    await user.clear(hashtagInput);
    await user.type(hashtagInput, "baru #Baru #seru");
    fireEvent.blur(hashtagInput);
    expect(onSave).toHaveBeenCalledWith("reels", "hashtags", ["#baru", "#seru"]);
  });

  it("shows the source credit under the caption without ever saving it", () => {
    const onSave = vi.fn();
    const props = { captions: CAPTIONS, editedFields: [], open: true, onToggle: vi.fn(), onSave };
    const { rerender } = render(<CaptionEditor {...props} credit="Sumber: YouTube - Budi" />);
    expect(screen.getByText("Ditambahkan otomatis: Sumber: YouTube - Budi")).toBeInTheDocument();
    const caption = screen.getByLabelText("Caption");
    expect(caption).toHaveValue("Isi TikTok");
    fireEvent.change(caption, { target: { value: "Isi baru" } });
    fireEvent.blur(caption);
    expect(onSave).toHaveBeenCalledWith("tiktok", "caption", "Isi baru");

    rerender(<CaptionEditor {...props} credit="" />);
    expect(screen.queryByText(/Ditambahkan otomatis/)).toBeNull();
  });
});
