export function LoadingRule({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={className ? `loading-rule ${className}` : "loading-rule"}
    >
      <span className="loading-rule-track" aria-hidden="true">
        <span className="loading-rule-run" />
      </span>
      <span className="sr-only">{label}</span>
    </div>
  );
}
