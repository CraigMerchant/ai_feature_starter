import { currentUser } from "../../core/auth.js";
import { addDays, nowLocal, read } from "./db.js";
import { membershipAllows, RULES } from "./rules.js";

// Every query the tools run. Fixed SQL with ? parameters: the model chooses
// values, never SQL, and a value can only ever be a value.

export interface ClassRow {
  sessionId: number;
  className: string;
  intensity: string;
  minutes: number;
  club: string;
  town: string;
  instructor: string;
  startsAt: string;
  capacity: number;
  booked: number;
  spacesLeft: number;
}

const CLASS_SELECT = `
  SELECT s.id AS sessionId, t.name AS className, t.intensity, t.minutes, c.name AS club, c.town,
         i.name AS instructor, s.starts_at AS startsAt, s.capacity,
         (SELECT count(*) FROM bookings b WHERE b.session_id = s.id AND b.status = 'Booked') AS booked
    FROM sessions s
    JOIN class_types t ON t.id = s.class_type_id
    JOIN clubs c ON c.id = s.club_id
    JOIN instructors i ON i.id = s.instructor_id`;

const withSpaces = (r: Omit<ClassRow, "spacesLeft">): ClassRow => ({ ...r, spacesLeft: r.capacity - r.booked });

export interface Member {
  id: string;
  name: string;
  membership: string;
  homeClub: string;
}

/**
 * The signed-in member, from currentUser(): the demo member when nobody signs
 * in. Every personal query uses this id, never one from the model.
 */
export function currentMember(): Member {
  const member = read()
    .prepare(
      `SELECT m.id, m.name, m.membership, c.name AS homeClub FROM members m JOIN clubs c ON c.id = m.home_club_id WHERE m.id = ?`,
    )
    .get(currentUser().id) as unknown as Member | undefined;
  if (!member) throw new Error("The signed-in user isn't a Pulse member.");
  return member;
}

export function findClasses(o: {
  from: string;
  days: number;
  town?: string;
  className?: string;
  partOfDay?: "morning" | "afternoon" | "evening";
  withSpacesOnly: boolean;
  limit: number;
}): ClassRow[] {
  const hours = { morning: ["00:00", "12:00"], afternoon: ["12:00", "17:00"], evening: ["17:00", "24:00"] };
  const [fromTime, untilTime] = o.partOfDay ? hours[o.partOfDay] : ["00:00", "24:00"];
  const rows = read()
    .prepare(
      `${CLASS_SELECT}
        WHERE s.starts_at > ? AND s.starts_at >= ? AND s.starts_at < ?
          AND substr(s.starts_at, 12, 5) >= ? AND substr(s.starts_at, 12, 5) < ?
          AND (? IS NULL OR lower(c.town) = lower(?))
          AND (? IS NULL OR lower(t.name) = lower(?))
        ORDER BY s.starts_at, c.name`,
    )
    .all(
      nowLocal(),
      `${o.from}T00:00`,
      `${addDays(o.from, o.days)}T00:00`,
      fromTime,
      untilTime,
      o.town ?? null,
      o.town ?? null,
      o.className ?? null,
      o.className ?? null,
    ) as unknown as Omit<ClassRow, "spacesLeft">[];
  return rows
    .map(withSpaces)
    .filter((r) => !o.withSpacesOnly || r.spacesLeft > 0)
    .slice(0, o.limit);
}

export const getClass = (sessionId: number) => {
  const row = read().prepare(`${CLASS_SELECT} WHERE s.id = ?`).get(sessionId) as
    Omit<ClassRow, "spacesLeft"> | undefined;
  return row ? withSpaces(row) : null;
};

export interface MyBooking {
  bookingId: number;
  sessionId: number;
  className: string;
  club: string;
  startsAt: string;
}

/** The signed-in member's upcoming bookings. */
export function myBookings(): MyBooking[] {
  return read()
    .prepare(
      `SELECT b.id AS bookingId, s.id AS sessionId, t.name AS className, c.name AS club, s.starts_at AS startsAt
         FROM bookings b
         JOIN sessions s ON s.id = b.session_id
         JOIN class_types t ON t.id = s.class_type_id
         JOIN clubs c ON c.id = s.club_id
        WHERE b.member_id = ? AND b.status = 'Booked' AND s.starts_at > ?
        ORDER BY s.starts_at`,
    )
    .all(currentMember().id, nowLocal()) as unknown as MyBooking[];
}

/** Why the signed-in member can't book this class, or null if they can. */
export function cantBook(c: ClassRow | null, member: Member, now = nowLocal()): string | null {
  if (!c) return "There's no such class. Use find_classes to get its sessionId.";
  if (c.startsAt <= now) return "That class has already started.";
  if (c.startsAt >= `${addDays(now.slice(0, 10), RULES.bookAheadDays + 1)}T00:00`)
    return `Classes can only be booked up to ${RULES.bookAheadDays} days ahead.`;
  if (!membershipAllows(member.membership, c.startsAt))
    return `${member.name} has an Off-peak membership, which can't book weekday classes from ${RULES.peak.from} until ${RULES.peak.until}.`;
  if (myBookings().some((b) => b.sessionId === c.sessionId)) return "You're already booked on that class.";
  if (c.spacesLeft <= 0) return "That class is full.";
  return null;
}
