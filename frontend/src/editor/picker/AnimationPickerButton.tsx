import { useState } from "react";
import { AnimationPickerModal, type PickerOption, type RenderSample } from "./AnimationPickerModal";

export interface AnimationPickerButtonProps<V extends string> {
  label: string;
  /** Dialog title when the visible label is too short on its own. */
  title?: string;
  description: string;
  options: ReadonlyArray<PickerOption<V>>;
  value: V;
  /** Shown when `value` is an older choice that is no longer among the options. */
  valueLabel?: string;
  locked: boolean;
  renderSample: RenderSample<V>;
  onPick: (value: V) => void;
}

export function AnimationPickerButton<V extends string>({
  label,
  title = label,
  description,
  options,
  value,
  valueLabel,
  locked,
  renderSample,
  onPick,
}: AnimationPickerButtonProps<V>) {
  const [open, setOpen] = useState(false);
  // Reset rather than hide, or the modal would pop back up once the render lock is released.
  if (locked && open) setOpen(false);

  const activeLabel = options.find((opt) => opt.value === value)?.label ?? valueLabel ?? value;

  return (
    <div className="editor-field">
      <span>{label}</span>
      <button
        type="button"
        className="anim-picker-trigger"
        aria-haspopup="dialog"
        aria-label={`${label}: ${activeLabel}`}
        disabled={locked}
        onClick={() => setOpen(true)}
      >
        <span>{activeLabel}</span>
        <span className="anim-picker-trigger-action">Ganti</span>
      </button>
      <AnimationPickerModal
        open={open}
        title={title}
        description={description}
        options={options}
        value={value}
        renderSample={renderSample}
        onPick={(picked) => {
          setOpen(false);
          if (picked !== value) onPick(picked);
        }}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
