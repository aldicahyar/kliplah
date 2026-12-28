import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
  useCreateUserPreset,
  useDeleteUserPreset,
  useUpdateUserPreset,
  useUserStylePresets,
  isPresetGone,
  type UserStylePreset,
} from "../../api/stylePresets";
import type { StylePreset } from "../../api/system";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { focusIfLost } from "../../lib/focusIfLost";
import { PresetNameForm } from "./PresetNameForm";
import { UserPresetTile, type PresetDialogKind } from "./UserPresetTile";

interface DialogState {
  kind: PresetDialogKind;
  preset: UserStylePreset;
}

interface GoneRename {
  id: string;
  message: string;
}

export interface UserPresetSectionProps {
  docStyle: Record<string, unknown>;
  locked: boolean;
  onApply: (preset: StylePreset) => void;
  /** `null` clears the previous message. */
  onNotice: (text: string | null) => void;
}

export function UserPresetSection({
  docStyle,
  locked,
  onApply,
  onNotice,
}: UserPresetSectionProps) {
  const { data: presets, isPending, isError, refetch } = useUserStylePresets();
  const createMutation = useCreateUserPreset();
  const updateMutation = useUpdateUserPreset();
  const deleteMutation = useDeleteUserPreset();
  const { mutateAsync: updatePreset } = updateMutation;
  const [savingOpen, setSavingOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [goneRename, setGoneRename] = useState<GoneRename | null>(null);
  const sectionRef = useRef<HTMLDivElement | null>(null);
  const docStyleRef = useRef(docStyle);
  docStyleRef.current = docStyle;
  const refocusSaveRef = useRef(false);
  const removedIdRef = useRef<string | null>(null);

  // The first control is the save button, or the name field while the save form is open.
  const focusFirstControl = () =>
    focusIfLost(sectionRef.current?.querySelector<HTMLElement>("button, input"));

  useEffect(() => {
    if (!savingOpen && refocusSaveRef.current) {
      refocusSaveRef.current = false;
      focusFirstControl();
    }
  }, [savingOpen]);

  useEffect(() => {
    const removedId = removedIdRef.current;
    if (removedId === null || dialog !== null || !presets) return;
    if (presets.some((preset) => preset.id === removedId)) return;
    removedIdRef.current = null;
    // The removed tile took the focus with it.
    focusFirstControl();
  }, [dialog, goneRename, presets]);

  const closeSaveForm = () => {
    refocusSaveRef.current = true;
    setSavingOpen(false);
    setSaveError(null);
  };

  const handleSave = async (name: string) => {
    onNotice(null);
    setSaveError(null);
    try {
      const created = await createMutation.mutateAsync({ name, style: docStyleRef.current });
      closeSaveForm();
      onNotice(`Preset "${created.name}" disimpan.`);
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : "Gagal menyimpan preset.");
    }
  };

  const handleRename = useCallback(
    async (id: string, name: string) => {
      onNotice(null);
      setGoneRename(null);
      try {
        const updated = await updatePreset({ id, name });
        onNotice(`Nama preset diganti menjadi "${updated.name}".`);
        return updated;
      } catch (err) {
        if (isPresetGone(err)) {
          // The reloaded list drops the tile together with its own error text, so the message is kept here.
          removedIdRef.current = id;
          setGoneRename({ id, message: err.message });
        }
        throw err;
      }
    },
    [onNotice, updatePreset],
  );

  const handleApply = useCallback(
    (preset: StylePreset) => {
      setGoneRename(null);
      onApply(preset);
    },
    [onApply],
  );

  const handleRequestDialog = useCallback((kind: PresetDialogKind, preset: UserStylePreset) => {
    setGoneRename(null);
    setDialogError(null);
    setDialog({ kind, preset });
  }, []);

  const dialogPending = updateMutation.isPending || deleteMutation.isPending;

  const handleDialogClose = () => {
    if (dialogPending) return;
    setDialogError(null);
    setDialog(null);
  };

  const handleDialogConfirm = async () => {
    if (!dialog || dialogPending) return;
    onNotice(null);
    setDialogError(null);
    try {
      if (dialog.kind === "overwrite") {
        const updated = await updatePreset({
          id: dialog.preset.id,
          style: docStyleRef.current,
        });
        setDialog(null);
        onNotice(`Preset "${updated.name}" diperbarui.`);
      } else {
        await deleteMutation.mutateAsync(dialog.preset.id);
        removedIdRef.current = dialog.preset.id;
        setDialog(null);
        onNotice(`Preset "${dialog.preset.name}" dihapus.`);
      }
    } catch (err) {
      if (isPresetGone(err)) removedIdRef.current = dialog.preset.id;
      const fallback =
        dialog.kind === "overwrite" ? "Gagal memperbarui preset." : "Gagal menghapus preset.";
      setDialogError(err instanceof ApiError ? err.message : fallback);
    }
  };

  const showHeading = isPending || isError || Boolean(presets && presets.length > 0);
  const goneMessage =
    goneRename && presets && !presets.some((preset) => preset.id === goneRename.id)
      ? goneRename.message
      : null;
  const dialogBody = dialog
    ? dialog.kind === "overwrite"
      ? `Gaya lama preset "${dialog.preset.name}" akan diganti dan tidak bisa dikembalikan. Klip yang sudah memakainya tidak berubah.`
      : `Preset "${dialog.preset.name}" akan dihapus dan tidak bisa dikembalikan. Klip yang sudah memakainya tidak berubah.`
    : "";

  return (
    <div className="user-preset-section" ref={sectionRef}>
      {savingOpen ? (
        <PresetNameForm
          initialName=""
          pending={createMutation.isPending}
          error={saveError}
          onSubmit={(name) => void handleSave(name)}
          onCancel={closeSaveForm}
        />
      ) : (
        <button
          type="button"
          className="editor-btn preset-save-btn"
          onClick={() => {
            setGoneRename(null);
            setSaveError(null);
            setSavingOpen(true);
          }}
        >
          + Simpan gaya klip ini
        </button>
      )}

      {goneMessage ? (
        <p className="editor-field-error" role="alert">
          {goneMessage}
        </p>
      ) : null}
      {showHeading ? <h3 className="style-preset-subheading caps">Preset saya</h3> : null}
      {isPending ? <p className="key-footnote">Memuat preset saya...</p> : null}
      {isError ? (
        <div className="preset-error-row">
          <p className="editor-field-error" role="alert">
            Preset saya gagal dimuat.
          </p>
          <button type="button" className="editor-btn" onClick={() => void refetch()}>
            Coba lagi
          </button>
        </div>
      ) : null}
      {presets && presets.length > 0 ? (
        <div className="style-preset-grid" role="group" aria-label="Preset saya">
          {presets.map((preset) => (
            <UserPresetTile
              key={preset.id}
              preset={preset}
              docStyle={docStyle}
              locked={locked}
              onApply={handleApply}
              onRename={handleRename}
              renamePending={updateMutation.isPending}
              onRequestDialog={handleRequestDialog}
            />
          ))}
        </div>
      ) : null}

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.kind === "overwrite" ? "Perbarui preset?" : "Hapus preset?"}
        body={dialogBody}
        confirmLabel={dialog?.kind === "overwrite" ? "Perbarui" : "Hapus"}
        cancelLabel="Batal"
        pending={dialogPending}
        onConfirm={() => void handleDialogConfirm()}
        onClose={handleDialogClose}
      >
        {dialogError ? (
          <p className="editor-field-error" role="alert">
            {dialogError}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
