import { useEffect, useRef, useState } from "react";
import { savedSampleUrl } from "../../../api/bumper";
import type { SavedBumperPreset } from "../../../api/bumperPresets";
import { focusIfLost } from "../../../lib/focusIfLost";
import { formatSeconds } from "../../audio/audioUi";
import { BlockMenu, type BlockMenuItem } from "../../timeline/BlockMenu";
import { PresetNameForm } from "../PresetNameForm";
import { SampleImage } from "./SampleImage";
import type { SampleQueue } from "./useSampleQueue";

export type SavedBumperChangeKind = "overwrite" | "delete";

/** The address changes with the clip and with what was saved, so that no old picture stays in sight. */
export function sampleOf(clipId: string, preset: SavedBumperPreset, clipRevision: string): string {
  return savedSampleUrl(clipId, preset.id, `${clipRevision} ${preset.updated_at}`);
}

export interface SavedBumperTileProps {
  preset: SavedBumperPreset;
  sampleUrl: string;
  aspect: string;
  samples: SampleQueue;
  /** Whether the clip has something to put in its place. */
  canOverwrite: boolean;
  onUse: () => void;
  /** Throws an error with the text to show. */
  onRename: (name: string) => Promise<void>;
  /** These are asked about first. */
  onChange: (kind: SavedBumperChangeKind) => void;
}

function useRename(onRename: SavedBumperTileProps["onRename"], menuButton: () => HTMLButtonElement | null) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const menuButtonRef = useRef(menuButton);
  menuButtonRef.current = menuButton;
  useEffect(() => {
    if (wasOpenRef.current && !open) focusIfLost(menuButtonRef.current());
    wasOpenRef.current = open;
  }, [open]);
  const submit = async (name: string) => {
    setPending(true);
    setError(null);
    try {
      await onRename(name);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Nama gagal diganti.");
    } finally {
      setPending(false);
    }
  };
  const show = (next: boolean) => {
    setError(null);
    setOpen(next);
  };
  return { open, pending, error, submit, show };
}

function TileFace({ preset, sampleUrl, aspect, samples, onUse }: SavedBumperTileProps) {
  if (preset.bumper === null) {
    return (
      <div className="cover-tile is-broken">
        <span>{preset.problem ?? "Bumper ini tidak bisa dibaca."}</span>
        <strong>{preset.name}</strong>
      </div>
    );
  }
  return (
    <button type="button" className="cover-tile" aria-label={`Pakai ${preset.name}`} title={preset.name} onClick={onUse}>
      {preset.bumper.kind === "kartu" ? (
        <SampleImage url={sampleUrl} aspect={aspect} samples={samples} />
      ) : (
        <span className="bumper-saved-video">
          <span>Video </span>
          <span>{formatSeconds(preset.bumper.duration)}</span>
        </span>
      )}
      <span className="bumper-saved-name">{preset.name}</span>
    </button>
  );
}

/** One saved intro or outro; pressing it puts a copy in the clip. */
export function SavedBumperTile(props: SavedBumperTileProps) {
  const { preset, canOverwrite, onRename, onChange } = props;
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const rename = useRename(onRename, () => menuButtonRef.current);
  const label = `Menu bumper ${preset.name}`;

  const deletion: BlockMenuItem = { id: "delete", label: "Hapus", onSelect: () => onChange("delete") };
  const items: BlockMenuItem[] =
    preset.bumper === null
      ? [deletion]
      : [
          {
            id: "overwrite", label: "Perbarui dari klip ini", disabled: !canOverwrite, onSelect: () => onChange("overwrite"),
          },
          { id: "rename", label: "Ganti nama", onSelect: () => rename.show(true) },
          deletion,
        ];
  const openMenu = () => {
    const rect = menuButtonRef.current?.getBoundingClientRect();
    if (rect) setMenuAnchor({ x: rect.left, y: rect.bottom + 2 });
  };

  return (
    <li className="style-preset-tile-wrap">
      <TileFace {...props} />
      <button
        ref={menuButtonRef}
        type="button"
        className="style-preset-menu-btn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menuAnchor !== null}
        onClick={openMenu}
      >
        {"\u22ef"}
      </button>
      {rename.open ? (
        <PresetNameForm
          initialName={preset.name}
          pending={rename.pending}
          error={rename.error}
          onSubmit={(name) => void rename.submit(name)}
          onCancel={() => rename.show(false)}
        />
      ) : null}
      {menuAnchor ? (
        <BlockMenu
          anchor={menuAnchor}
          items={items}
          label={label}
          onClose={() => {
            setMenuAnchor(null);
            // The chosen item is about to go. No scrolling: a press elsewhere, which also closes the menu, must land.
            menuButtonRef.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </li>
  );
}
