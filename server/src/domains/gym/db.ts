import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { todayIn } from "../../core/dates.js";

// The gym's database: SQLite, through Node's built-in node:sqlite, so there's
// no package to install and no server to run. It's a file next to this one
// (gym.db, git-ignored), made afresh each time the server starts, with made-up
// data for the next three weeks. So it deploys anywhere, and a demo resets
// itself on every restart. Open it with any SQLite tool to look inside.
//
// Two connections: a read-only one for every question, and a writer used only
// when a person approves a booking or a cancellation (see actions in index.ts).

export const TIME_ZONE = "Europe/London";
const FILE = process.env.GYM_DB_FILE?.trim() || fileURLToPath(new URL("./gym.db", import.meta.url));

const SCHEMA = `
CREATE TABLE clubs (id TEXT PRIMARY KEY, name TEXT NOT NULL, town TEXT NOT NULL);
CREATE TABLE instructors (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE class_types (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL,
  intensity TEXT NOT NULL CHECK (intensity IN ('Low', 'Medium', 'High')), minutes INTEGER NOT NULL
);
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  class_type_id INTEGER NOT NULL REFERENCES class_types(id),
  club_id TEXT NOT NULL REFERENCES clubs(id),
  instructor_id INTEGER NOT NULL REFERENCES instructors(id),
  starts_at TEXT NOT NULL,            -- local time, YYYY-MM-DDTHH:MM
  capacity INTEGER NOT NULL CHECK (capacity > 0)
);
CREATE INDEX sessions_by_time ON sessions (starts_at);
CREATE TABLE members (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, home_club_id TEXT NOT NULL REFERENCES clubs(id),
  membership TEXT NOT NULL CHECK (membership IN ('Anytime', 'Off-peak'))
);
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  status TEXT NOT NULL CHECK (status IN ('Booked', 'Cancelled')),
  booked_at TEXT NOT NULL
);
-- One live booking per member per class.
CREATE UNIQUE INDEX one_booking ON bookings (session_id, member_id) WHERE status = 'Booked';
`;

/** The signed-in member. A fixed demo member here; in a real app, the id comes from the sign-in. */
export const DEMO_MEMBER_ID = "M-1001";

const CLUBS = [
  ["leeds", "Pulse Leeds Central", "Leeds"],
  ["york", "Pulse York", "York"],
  ["harrogate", "Pulse Harrogate", "Harrogate"],
] as const;
const INSTRUCTORS = ["Amira", "Ben", "Chloe", "Dev", "Ellie", "Fin"];
const CLASS_TYPES = [
  ["Yoga", "Slow, stretching flow for strength and flexibility. All levels.", "Low", 60],
  ["Pilates", "Core strength and posture, on mats.", "Low", 45],
  ["Spin", "Indoor cycling to music, with intervals.", "High", 45],
  ["HIIT", "Short bursts of hard work and short rests. Bodyweight and kettlebells.", "High", 30],
  ["Body Pump", "Barbell workout for the whole body, with light to moderate weights.", "Medium", 55],
  ["Boxfit", "Pads, bags and conditioning. No sparring.", "High", 45],
  ["Aqua", "Low-impact workout in the pool. Swimming not needed.", "Low", 45],
] as const;
// Each club's timetable: [hour, class name, capacity], the same every day, with a rest day on Sunday evenings.
const TIMETABLE: Record<string, [string, string, number][]> = {
  leeds: [
    ["07:00", "Spin", 20],
    ["09:30", "Yoga", 18],
    ["12:15", "HIIT", 16],
    ["17:30", "Body Pump", 24],
    ["18:30", "Spin", 20],
    ["19:30", "Boxfit", 14],
  ],
  york: [
    ["06:45", "HIIT", 16],
    ["10:00", "Pilates", 15],
    ["13:00", "Aqua", 20],
    ["18:00", "Yoga", 18],
    ["19:00", "Spin", 18],
  ],
  harrogate: [
    ["08:00", "Yoga", 16],
    ["11:00", "Aqua", 18],
    ["17:45", "Pilates", 14],
    ["19:00", "HIIT", 16],
  ],
};
export const SEED_DAYS = 21;

/** A small seeded random generator, so the made-up bookings are the same for the same day. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

function create(db: DatabaseSync, today: string) {
  db.exec(SCHEMA);
  const rand = random(Number(today.replaceAll("-", "")));
  const insert = (sql: string) => db.prepare(sql);
  const club = insert("INSERT INTO clubs VALUES (?, ?, ?)");
  for (const c of CLUBS) club.run(...c);
  const instructor = insert("INSERT INTO instructors (name) VALUES (?)");
  for (const name of INSTRUCTORS) instructor.run(name);
  const type = insert("INSERT INTO class_types (name, description, intensity, minutes) VALUES (?, ?, ?, ?)");
  for (const t of CLASS_TYPES) type.run(...t);
  const typeId = new Map<string, number>(CLASS_TYPES.map((t, i) => [t[0], i + 1]));

  const member = insert("INSERT INTO members VALUES (?, ?, ?, ?)");
  member.run(DEMO_MEMBER_ID, "Jamie Reid", "leeds", "Off-peak");
  // Other members, so classes fill up. Their bookings are never shown to the signed-in member.
  for (let i = 2; i <= 60; i++)
    member.run(`M-${1000 + i}`, `Member ${1000 + i}`, CLUBS[i % 3][0], i % 4 ? "Anytime" : "Off-peak");

  const session = insert(
    "INSERT INTO sessions (class_type_id, club_id, instructor_id, starts_at, capacity) VALUES (?, ?, ?, ?, ?)",
  );
  const booking = insert("INSERT INTO bookings (session_id, member_id, status, booked_at) VALUES (?, ?, 'Booked', ?)");
  db.exec("BEGIN");
  for (let d = 0; d < SEED_DAYS; d++) {
    const date = addDays(today, d);
    const sunday = new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
    for (const [clubId] of CLUBS) {
      for (const [time, name, capacity] of TIMETABLE[clubId]) {
        if (sunday && time >= "17:00") continue;
        const { lastInsertRowid } = session.run(
          typeId.get(name)!,
          clubId,
          1 + Math.floor(rand() * INSTRUCTORS.length),
          `${date}T${time}`,
          capacity,
        );
        // Evenings and the next few days fill up most.
        const popularity = (time >= "17:00" ? 0.8 : 0.45) * (d < 4 ? 1.15 : 0.7);
        const taken = Math.min(capacity, Math.round(capacity * popularity * (0.6 + rand() * 0.6)));
        for (let m = 0; m < taken; m++)
          booking.run(lastInsertRowid, `M-${1002 + ((Number(lastInsertRowid) * 7 + m) % 59)}`, `${today}T08:00`);
      }
    }
  }
  // The demo member already has two classes booked.
  const mine = db.prepare(
    `SELECT s.id FROM sessions s JOIN class_types t ON t.id = s.class_type_id
      WHERE s.club_id = 'leeds' AND t.name = ? AND s.starts_at > ?
        AND (SELECT count(*) FROM bookings b WHERE b.session_id = s.id AND b.status = 'Booked') < s.capacity
      ORDER BY s.starts_at LIMIT 1`,
  );
  for (const [name, after] of [
    ["Yoga", `${addDays(today, 1)}T00:00`],
    ["HIIT", `${addDays(today, 3)}T00:00`],
  ]) {
    const row = mine.get(name, after) as { id: number } | undefined;
    if (row) booking.run(row.id, DEMO_MEMBER_ID, `${today}T08:00`);
  }
  db.exec("COMMIT");
}

let reader: DatabaseSync | null = null;
let writer: DatabaseSync | null = null;

/** Makes the database afresh, with data from today, and opens the connections. Runs once per process. */
function open() {
  if (reader) return;
  mkdirSync(dirname(FILE), { recursive: true });
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${FILE}${suffix}`, { force: true });
  writer = new DatabaseSync(FILE);
  writer.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;");
  create(writer, todayIn(TIME_ZONE));
  reader = new DatabaseSync(FILE, { readOnly: true });
}

/** The read-only connection: every question's queries go through this. */
export function read(): DatabaseSync {
  open();
  return reader!;
}

/**
 * Runs fn in one write transaction. BEGIN IMMEDIATE takes the write lock
 * straight away, so the check that a class has a space and the booking can't
 * be split by another booking. Anything that throws rolls it all back.
 */
export function transaction<T>(fn: (db: DatabaseSync) => T): T {
  open();
  const db = writer!;
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn(db);
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function closeDb() {
  reader?.close();
  writer?.close();
  reader = writer = null;
}

/** Now, in the gym's local time, as YYYY-MM-DDTHH:MM, to compare with starts_at. */
export function nowLocal(now = new Date()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export { addDays };
