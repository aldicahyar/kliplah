import type { ReactNode } from "react";

export interface StatusNoticeProps {
  title: string;
  message?: ReactNode;
  items?: string[];
  role?: "alert" | "status";
  action?: ReactNode;
}

/** Monochrome editorial notice block with thick top/left rule and zero status colors. */
export function StatusNotice({
  title,
  message,
  items,
  role = "status",
  action,
}: StatusNoticeProps) {
  return (
    <section
      className="status-notice"
      role={role}
      aria-live={role === "alert" ? "assertive" : "polite"}
    >
      <div className="caps">{title}</div>
      {message ? <p className="standfirst">{message}</p> : null}
      {items && items.length > 0 ? (
        <ul className="status-notice-list">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
      {action ? <div>{action}</div> : null}
    </section>
  );
}
