import type { ReactNode } from "react";
import {
  ANIMATION_LABELS,
  IN_TYPE_OPTIONS,
  NEW_IN_TYPE_OPTIONS,
  OUT_ANIMATION_LABELS,
  OUT_TYPE_OPTIONS,
} from "../animationOptions";
import { AnimationPickerButton } from "./AnimationPickerButton";
import type { PickerOption } from "./AnimationPickerModal";
import type { SampleDirection } from "./animationSample";

export type InOutSubject = "hook" | "label" | "source" | "sticker" | "shape";

interface InOutPickerCopy {
  inLabel: string;
  outLabel: string;
  inTitle: string;
  outTitle: string;
  inDescription: string;
  outDescription: string;
  inOptions: ReadonlyArray<PickerOption<string>>;
}

const IN_OUT_PICKER_COPY: Record<InOutSubject, InOutPickerCopy> = {
  hook: {
    inLabel: "Animasi masuk hook",
    outLabel: "Animasi keluar hook",
    inTitle: "Animasi masuk hook",
    outTitle: "Animasi keluar hook",
    inDescription: "Gerak saat hook mulai tampil.",
    outDescription: "Gerak saat hook selesai tampil.",
    inOptions: IN_TYPE_OPTIONS,
  },
  label: {
    inLabel: "Animasi masuk label",
    outLabel: "Animasi keluar label",
    inTitle: "Animasi masuk label",
    outTitle: "Animasi keluar label",
    inDescription: "Gerak saat label mulai tampil.",
    outDescription: "Gerak saat label selesai tampil.",
    inOptions: IN_TYPE_OPTIONS,
  },
  source: {
    inLabel: "Animasi masuk label sumber",
    outLabel: "Animasi keluar label sumber",
    inTitle: "Animasi masuk label sumber",
    outTitle: "Animasi keluar label sumber",
    inDescription: "Gerak saat label sumber mulai tampil.",
    outDescription: "Gerak saat label sumber selesai tampil.",
    inOptions: IN_TYPE_OPTIONS,
  },
  sticker: {
    inLabel: "Masuk",
    outLabel: "Keluar",
    inTitle: "Animasi masuk stiker",
    outTitle: "Animasi keluar stiker",
    inDescription: "Gerak saat stiker mulai tampil.",
    outDescription: "Gerak saat stiker selesai tampil.",
    inOptions: NEW_IN_TYPE_OPTIONS,
  },
  shape: {
    inLabel: "Masuk",
    outLabel: "Keluar",
    inTitle: "Animasi masuk bentuk",
    outTitle: "Animasi keluar bentuk",
    inDescription: "Gerak saat bentuk mulai tampil.",
    outDescription: "Gerak saat bentuk selesai tampil.",
    inOptions: NEW_IN_TYPE_OPTIONS,
  },
};

export interface InOutAnimationPickersProps {
  subject: InOutSubject;
  inValue: string;
  outValue: string;
  locked: boolean;
  renderSample: (direction: SampleDirection, type: string, timeS: number | null) => ReactNode;
  onChange: (animation: { in: string; out: string }) => void;
}

/** The pair of in and out pickers of an element; picking one side keeps the other. */
export function InOutAnimationPickers({
  subject,
  inValue,
  outValue,
  locked,
  renderSample,
  onChange,
}: InOutAnimationPickersProps) {
  const copy = IN_OUT_PICKER_COPY[subject];
  return (
    <>
      <AnimationPickerButton
        label={copy.inLabel}
        title={copy.inTitle}
        description={copy.inDescription}
        options={copy.inOptions}
        value={inValue}
        valueLabel={ANIMATION_LABELS[inValue]}
        locked={locked}
        renderSample={(type, timeS) => renderSample("in", type, timeS)}
        onPick={(type) => onChange({ in: type, out: outValue })}
      />
      <AnimationPickerButton
        label={copy.outLabel}
        title={copy.outTitle}
        description={copy.outDescription}
        options={OUT_TYPE_OPTIONS}
        value={outValue}
        valueLabel={OUT_ANIMATION_LABELS[outValue]}
        locked={locked}
        renderSample={(type, timeS) => renderSample("out", type, timeS)}
        onPick={(type) => onChange({ in: inValue, out: type })}
      />
    </>
  );
}
