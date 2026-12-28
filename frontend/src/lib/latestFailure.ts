export interface Failure {
  message: string | null | undefined;
  /** When the action that failed was sent (`submittedAt` of its mutation). */
  at: number;
}

/** The page has one alert, so an older failure must not hide the newest one (for example a failed undo). */
export function latestFailure(failures: Failure[]): string | null {
  let latest: Failure | null = null;
  for (const failure of failures) {
    if (failure.message && (!latest || failure.at >= latest.at)) latest = failure;
  }
  return latest?.message ?? null;
}
