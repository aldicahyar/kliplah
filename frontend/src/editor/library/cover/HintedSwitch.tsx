import { useId } from "react";

export interface HintedSwitchProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  hint?: string;
  onChange: (on: boolean) => void;
}

export function HintedSwitch({ label, checked, disabled = false, hint, onChange }: HintedSwitchProps) {
  const hintId = useId();
  return (
    <div className="cover-switch">
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{label}</span>
      </label>
      {hint ? (
        <span id={hintId} className="key-footnote">
          {hint}
        </span>
      ) : null}
    </div>
  );
}
