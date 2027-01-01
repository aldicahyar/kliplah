import { canvasFor } from "../../canvas";
import { COVER_TABLE, type ClassicCoverSpec } from "../../cover/coverDoc";
import { slotAspectForPreset } from "../../cover/freeCrop";
import { CropFullCardPreview } from "./CropFullCardPreview";
import { FreeCropEditorModal } from "./FreeCropEditorModal";
import type { useFreeCropDraft } from "./useFreeCropDraft";

export interface ClassicCropModalProps {
  cropDraft: ReturnType<typeof useFreeCropDraft>;
  classic: ClassicCoverSpec | null;
  aspect: string;
}

/** Renders `Modal v5` wired to classic cover text/style defaults and live full-card preview. */
export function ClassicCropModal({ cropDraft, classic, aspect }: ClassicCropModalProps) {
  const activeDraft = cropDraft.draft;
  if (!activeDraft) return null;
  const defaults = COVER_TABLE.defaults;
  const slotAspect = slotAspectForPreset("klasik", canvasFor(aspect));
  return (
    <FreeCropEditorModal
      key={activeDraft.rev}
      open
      title="Atur Crop Sampul"
      resultLabel="Hasil Sampul"
      sourceUrl={activeDraft.sourceUrl}
      sourceSize={activeDraft.sourceSize}
      slotAspect={slotAspect}
      initialCrop={activeDraft.initialCrop}
      saving={activeDraft.saving}
      sourceFailed={activeDraft.sourceFailed}
      error={activeDraft.error}
      refetchPending={activeDraft.refetchPending}
      onRefetch={activeDraft.origin === "new-player" ? cropDraft.refetchPlayer : undefined}
      onCropChange={cropDraft.updateLiveCrop}
      onCommitPreview={cropDraft.commitLiveCrop}
      onSourceLoad={cropDraft.updateSourceSize}
      onSourceError={cropDraft.handleSourceError}
      onSave={cropDraft.save}
      onCancel={cropDraft.cancel}
      fullCardPreview={
        <CropFullCardPreview
          aspect={aspect}
          sourceUrl={activeDraft.sourceUrl}
          sourceSize={activeDraft.sourceSize}
          crop={activeDraft.liveCrop}
          titleText={classic?.text ?? defaults.text}
          smallText={classic?.small_text ?? defaults.small_text}
          accentColor={classic?.accent_color ?? defaults.accent_color}
          fontFamily={classic?.font_family ?? defaults.font_family}
          dimPct={classic?.dim ?? defaults.dim}
          uppercase={classic?.uppercase ?? defaults.uppercase}
        />
      }
    />
  );
}
