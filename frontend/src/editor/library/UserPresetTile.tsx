import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import type { UserStylePreset } from "../../api/stylePresets";
import type { StylePreset } from "../../api/system";
import { focusIfLost } from "../../lib/focusIfLost";
import { isPresetActive } from "../stylePresets";
import { BlockMenu, type BlockMenuItem } from "../timeline/BlockMenu";
import { PresetNameForm } from "./PresetNameForm";
import { StylePresetTile } from "./StylePresetTile";

export const USER_PRESET_DESCRIPTION = "Preset buatan sendiri.";

/** Actions that need a confirmation first. */
export type PresetDialogKind = "overwrite" | "delete";

export interface UserPresetTileProps {
  preset: UserStylePreset;
  docStyle: Record<string, unknown>;
  locked: boolean;
  onApply: (preset: StylePreset) => void;
  onRename: (id: string, name: string) => Promise<UserStylePreset>;
  renamePending: boolean;
  onRequestDialog: (kind: PresetDialogKind, preset: UserStylePreset) => void;
}

export const UserPresetTile = memo(function UserPresetTile({
  preset,
  docStyle,
  locked,
  onApply,
  onRename,
  renamePending,
  onRequestDialog,
}: UserPresetTileProps) {
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const refocusAfterRenameRef = useRef(false);

  useEffect(() => {
    if (!renaming && refocusAfterRenameRef.current) {
      refocusAfterRenameRef.current = false;
      focusIfLost(menuBtnRef.current);
    }
  }, [renaming]);

  const stylePreset = useMemo<StylePreset | null>(() => {
    if (!preset.style) return null;
    return {
      id: preset.id,
      name: preset.name,
      description: USER_PRESET_DESCRIPTION,
      style: preset.style,
    };
  }, [preset.id, preset.name, preset.style]);

  const closeRename = () => {
    refocusAfterRenameRef.current = true;
    setRenaming(false);
    setRenameError(null);
  };

  const handleRenameSubmit = async (name: string) => {
    setRenameError(null);
    try {
      await onRename(preset.id, name);
      closeRename();
    } catch (err) {
      setRenameError(err instanceof ApiError ? err.message : "Gagal memperbarui preset.");
    }
  };

  const menuItems: BlockMenuItem[] = [
    {
      id: "rename",
      label: "Ganti nama",
      onSelect: () => {
        setRenameError(null);
        setRenaming(true);
      },
    },
    {
      id: "overwrite",
      label: "Perbarui dengan gaya klip ini",
      onSelect: () => onRequestDialog("overwrite", preset),
    },
    {
      id: "delete",
      label: "Hapus",
      onSelect: () => onRequestDialog("delete", preset),
    },
  ];

  const handleOpenMenu = () => {
    const rect = menuBtnRef.current?.getBoundingClientRect();
    setMenuAnchor(rect ? { x: rect.left, y: rect.bottom + 2 } : { x: 8, y: 8 });
  };

  return (
    <div className="style-preset-tile-wrap">
      {stylePreset ? (
        <StylePresetTile
          preset={stylePreset}
          active={isPresetActive(docStyle, stylePreset.style)}
          locked={locked}
          onApply={onApply}
          hideName={renaming}
        />
      ) : (
        <div className="style-preset-tile style-preset-tile-broken">
          <div className="style-preset-problem">
            <span className="style-preset-problem-text">
              {preset.problem ?? "Isi preset ini tidak bisa dibaca."}
            </span>
          </div>
          {renaming ? null : <span className="style-preset-name">{preset.name}</span>}
        </div>
      )}

      <button
        ref={menuBtnRef}
        type="button"
        className="style-preset-menu-btn"
        aria-label={`Menu preset ${preset.name}`}
        aria-haspopup="menu"
        aria-expanded={menuAnchor !== null}
        onClick={handleOpenMenu}
      >
        {"\u22ef"}
      </button>

      {renaming ? (
        <PresetNameForm
          initialName={preset.name}
          pending={renamePending}
          error={renameError}
          onSubmit={(name) => void handleRenameSubmit(name)}
          onCancel={closeRename}
        />
      ) : null}

      {menuAnchor ? (
        <BlockMenu
          anchor={menuAnchor}
          items={menuItems}
          label={`Menu preset ${preset.name}`}
          onClose={() => {
            setMenuAnchor(null);
            // Also after an item is chosen: ConfirmDialog returns focus to whatever had it when it opened, and the
            // menu item is gone by then. The rename field takes focus itself when it mounts.
            // No scrolling: a press elsewhere closes the menu too, and must still land where the user pressed.
            menuBtnRef.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </div>
  );
});
