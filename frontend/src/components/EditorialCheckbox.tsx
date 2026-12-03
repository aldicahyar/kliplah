import { useId } from "react";

export interface EditorialCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Animated SVG stroke-draw checkbox adapted to Editorial Newsroom tokens.
 */
export function EditorialCheckbox({
  checked,
  onChange,
  label,
  disabled = false,
  className = "",
}: EditorialCheckboxProps) {
  const id = useId();
  return (
    <label htmlFor={id} className={`ed-checkbox ${checked ? "is-checked" : ""} ${className}`.trim()}>
      <input
        id={id}
        type="checkbox"
        className="ed-checkbox-input"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="ed-checkbox-box" aria-hidden="true">
        <svg viewBox="0 0 16 16" className="ed-checkbox-svg" fill="none">
          <path
            d="M3.2 8.4L6.6 11.6L12.8 4.4"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="square"
            strokeLinejoin="miter"
            className="ed-checkbox-path"
          />
        </svg>
      </span>
      <span className="ed-checkbox-label">{label}</span>
    </label>
  );
}
