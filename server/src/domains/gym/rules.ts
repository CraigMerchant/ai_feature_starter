// The gym's booking rules, in code. docs/booking-rules.md says the same in
// words, and a test checks the two agree.

export const RULES = {
  /** Classes can be booked this many days ahead. */
  bookAheadDays: 7,
  /** Cancelling less than this many hours before the start is a late cancellation. */
  lateCancelHours: 2,
  /** Peak hours on weekdays, when Off-peak members can't book: classes starting from 16:00 until before 20:00. */
  peak: { from: "16:00", until: "20:00" },
};

/** Whether a member's membership lets them book a class at this time (local YYYY-MM-DDTHH:MM). */
export function membershipAllows(membership: string, startsAt: string): boolean {
  if (membership !== "Off-peak") return true;
  const weekday = new Date(`${startsAt.slice(0, 10)}T12:00:00Z`).getUTCDay();
  const time = startsAt.slice(11, 16);
  const weekend = weekday === 0 || weekday === 6;
  return weekend || time < RULES.peak.from || time >= RULES.peak.until;
}
