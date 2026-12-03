import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface LiquidButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "signal" | "outline";
  children: ReactNode;
}

/**
 * Editorial button with a smooth liquid fill sweep on hover/focus,
 * adapted to the 60/30/10 Desert Sand / Olive / Signal Yellow palette.
 */
export function LiquidButton({
  variant = "outline",
  className = "",
  type = "button",
  children,
  ...rest
}: LiquidButtonProps) {
  const variantClass = variant === "signal" ? "btn-signal liquid-btn--signal" : "btn-outline liquid-btn--outline";
  return (
    <button
      type={type}
      className={`liquid-btn ${variantClass} ${className}`.trim()}
      {...rest}
    >
      <span className="liquid-btn-wave" aria-hidden="true" />
      <span className="liquid-btn-label">{children}</span>
    </button>
  );
}
