import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { withPanelLook } from "../editor/panelStyle";
import { HookProps } from "../editor/properties/HookProps";
import { keywordControls } from "./keywordControls";

const CTX: DocContext = { duration: 10, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  const base: EditDoc = {
    aspect: "9:16",
    hook_text: "Kenapa dokter susah?",
    hook_marks: [],
    pieces: [],
    subtitles: [],
    layout_segments: [],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    style: {
      font_family: "Montserrat ExtraBold",
      hook: { enabled: true, duration: 3, size: 72, color: "#123456", outline_color: "#654321" },
    },
    ...overrides,
  };
  return { ...base, style: withPanelLook(base.style, "krem-merah") };
}

function renderWithClient(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {node}
    </QueryClientProvider>,
  );
}

describe("editor/properties/TitlePanelProps", () => {
  it("shows panel controls instead of ordinary hook controls and warns when title is off or empty", () => {
    const dispatch = vi.fn();
    const doc = makeDoc();
    const { rerender } = renderWithClient(
      <HookProps
        doc={doc}
        hookOptions={[]}
        language="id"
        titleLanguage="id"
        locked={false}
        dispatch={dispatch}
        preview={dispatch}
        commit={vi.fn()}
        keywords={keywordControls(dispatch)}
      />,
    );
    expect(screen.getByLabelText("Gaya panel")).toBeInTheDocument();
    expect(screen.getByLabelText("Huruf")).toBeInTheDocument();
    expect(screen.getByLabelText("Ukuran")).toBeInTheDocument();
    expect(screen.getByLabelText("Warna latar")).toBeInTheDocument();
    expect(screen.getByLabelText("Warna teks")).toBeInTheDocument();
    expect(screen.getByLabelText("Warna penekanan")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Matikan panel" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Durasi hook (detik)")).toBeNull();
    expect(screen.queryByText("Panel tidak tampil karena judul kosong atau dimatikan.")).toBeNull();

    const emptyDoc = makeDoc({ hook_text: "" });
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <HookProps
          doc={emptyDoc}
          hookOptions={[]}
          language="id"
          titleLanguage="id"
          locked={true}
          dispatch={dispatch}
          preview={dispatch}
          commit={vi.fn()}
          keywords={keywordControls(dispatch)}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Panel tidak tampil karena judul kosong atau dimatikan.")).toBeInTheDocument();
    expect(screen.getByLabelText("Gaya panel")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Matikan panel" })).toBeDisabled();
  });

  it("restores old hook settings when Matikan panel is pressed", () => {
    let latest = makeDoc();
    function Harness() {
      const [doc, setDoc] = useState(latest);
      latest = doc;
      const send = (action: EditAction) => setDoc((prev) => reduceDoc(prev, action, CTX));
      return (
        <HookProps
          doc={doc}
          hookOptions={[]}
          language="id"
          titleLanguage="id"
          locked={false}
          dispatch={send}
          preview={send}
          commit={vi.fn()}
          keywords={keywordControls(send)}
        />
      );
    }
    renderWithClient(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Matikan panel" }));
    expect(screen.getByLabelText("Durasi hook (detik)")).toHaveValue(3);
    expect(latest.style.hook).toMatchObject({ color: "#123456", size: 72, outline_color: "#654321" });
    expect(screen.getByLabelText("Huruf judul")).toHaveValue("");
  });
});
