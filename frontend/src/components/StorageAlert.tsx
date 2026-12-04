import { Link } from "react-router-dom";
import { useStorageSummary } from "../api/storage";

/** First storage warning (data over limit, disk low) with a link to Pengaturan > Penyimpanan; nothing when clean. */
export function StorageAlert({ className }: { className?: string }) {
  const { data } = useStorageSummary();
  const warning = data?.warnings[0];
  if (!warning) {
    return null;
  }
  return (
    <div className={className ? `storage-alert ${className}` : "storage-alert"} role="status">
      <span>{warning}</span>
      <Link to="/penyimpanan">Kelola penyimpanan</Link>
    </div>
  );
}
