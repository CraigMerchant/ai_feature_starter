export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date as YYYY-MM-DD in a time zone (default: the server's). */
export function todayIn(timeZone?: string, now = new Date()): string {
  // en-CA formats dates as YYYY-MM-DD.
  return now.toLocaleDateString("en-CA", timeZone ? { timeZone } : undefined);
}

export const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** A date (YYYY-MM-DD) plus some days. */
export const addDaysTo = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
