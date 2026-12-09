export const NOTIFY_PREF_KEY = "kliplah.notify.enabled";

export function readNotifyEnabled(): boolean {
  try {
    return window.localStorage.getItem(NOTIFY_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeNotifyEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(NOTIFY_PREF_KEY, enabled ? "1" : "0");
  } catch {
    // Abaikan galat penyimpanan di lingkungan terbatas.
  }
}

export function canNotify(): boolean {
  return typeof Notification !== "undefined";
}
