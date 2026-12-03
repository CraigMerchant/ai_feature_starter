import { currentUser } from "../../core/auth.js";

// Made-up data for a made-up employer, Brightwater Ltd.
//
// The assistant acts for the signed-in employee, from currentUser(). In the demo
// (AUTH=none), that's the fixed demo employee (demoUser in index.ts). With
// sign-in (AUTH=jwt), the token's user is matched to an employee by id or email,
// so a tool can only ever see that person's data.

export interface Employee {
  id: string;
  name: string;
  email: string;
  team: string;
  office: string;
  manager: string;
  leave: {
    year: string;
    entitlementDays: number;
    carriedOverDays: number;
    takenDays: number;
    booked: { from: string; to: string; days: number }[];
  };
}

export interface Ticket {
  id: string;
  employeeId: string;
  title: string;
  status: "Open" | "In progress" | "Waiting for you" | "Resolved";
  updated: string;
  lastUpdate: string;
}

export const DEMO_EMPLOYEE_ID = "E1042";

const employees: Employee[] = [
  {
    id: "E1042",
    name: "Alex Morgan",
    email: "alex.morgan@brightwater.example",
    team: "Finance",
    office: "Leeds",
    manager: "Priya Shah",
    leave: {
      year: "January to December 2026",
      entitlementDays: 25,
      carriedOverDays: 3,
      takenDays: 14.5,
      booked: [
        { from: "2026-12-21", to: "2026-12-24", days: 4 },
        { from: "2026-12-29", to: "2026-12-31", days: 3 },
      ],
    },
  },
];

const tickets: Ticket[] = [
  {
    id: "IT-2381",
    employeeId: "E1042",
    title: "VPN disconnects every few minutes at home",
    status: "Waiting for you",
    updated: "2026-11-28",
    lastUpdate: "We've pushed a new VPN profile. Please restart your laptop and tell us if it still drops.",
  },
  {
    id: "IT-2305",
    employeeId: "E1042",
    title: "Second monitor for the Leeds office desk",
    status: "Resolved",
    updated: "2026-11-12",
    lastUpdate: "Monitor delivered to desk L3-14.",
  },
  {
    id: "IT-2390",
    employeeId: "E2077",
    title: "Someone else's ticket, which the demo user must never see",
    status: "Open",
    updated: "2026-11-30",
    lastUpdate: "",
  },
];

/** The signed-in employee. Every tool goes through this, never through a name or id the model supplies. */
export function currentEmployee(): Employee {
  const user = currentUser();
  const employee = employees.find((e) => e.id === user.id || (user.email && e.email === user.email.toLowerCase()));
  if (!employee) throw new Error("There's no employee record for the signed-in user.");
  return employee;
}

export function remainingLeave(e: Employee): number {
  const booked = e.leave.booked.reduce((sum, b) => sum + b.days, 0);
  return e.leave.entitlementDays + e.leave.carriedOverDays - e.leave.takenDays - booked;
}

export const ticketsFor = (employeeId: string) => tickets.filter((t) => t.employeeId === employeeId);

// A stand-in for the IT ticket system's "create ticket" API. It returns a
// ticket number but keeps nothing: on a public demo, every visitor is the same
// demo employee, so a shared list would show one visitor's ticket to the next.
// A real integration would send actionId as an idempotency key, so an action
// can't create two tickets.
let nextTicket = 2400;
export async function submitTicket(ticket: {
  employeeId: string;
  category: string;
  summary: string;
  details: string;
  urgency: string;
  actionId?: string;
}): Promise<{ id: string; replyWithin: string }> {
  return { id: `IT-${++nextTicket}`, replyWithin: ticket.urgency === "High" ? "4 working hours" : "1 working day" };
}
