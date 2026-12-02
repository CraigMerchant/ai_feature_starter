// Made-up policies for a made-up insurer, Harbourline Insurance. In a real
// domain, find_policy would call the policy administration system.

export interface Policy {
  number: string;
  holder: string;
  product: "Home" | "Car";
  status: "Active" | "Lapsed" | "Cancelled";
  /** Renewal date, or the date it lapsed or was cancelled. */
  renewalDate: string;
  excess: { standard: number; escapeOfWater?: number; windscreen?: number };
  extras: string[];
  claims: { ref: string; type: string; status: string; opened: string; handler: string }[];
}

const policies: Policy[] = [
  {
    number: "HL-204816",
    holder: "Margaret Ellis",
    product: "Home",
    status: "Active",
    renewalDate: "2027-03-14",
    excess: { standard: 250, escapeOfWater: 500 },
    extras: ["Home emergency cover", "Accidental damage"],
    claims: [],
  },
  {
    number: "HL-318452",
    holder: "Daniel Okafor",
    product: "Car",
    status: "Active",
    renewalDate: "2027-06-02",
    excess: { standard: 350, windscreen: 95 },
    extras: ["Courtesy car", "Legal expenses"],
    claims: [],
  },
  {
    number: "HL-207733",
    holder: "Sophie Turner",
    product: "Home",
    status: "Active",
    renewalDate: "2027-01-20",
    excess: { standard: 250, escapeOfWater: 500 },
    extras: [],
    claims: [
      {
        ref: "CLM-55102",
        type: "Storm",
        status: "Waiting for a surveyor's report",
        opened: "2026-11-04",
        handler: "Tom Price",
      },
    ],
  },
  {
    number: "HL-199020",
    holder: "Graham Wells",
    product: "Home",
    status: "Lapsed",
    renewalDate: "2026-09-30",
    excess: { standard: 250 },
    extras: [],
    claims: [],
  },
];

export const findPolicy = (number: string) =>
  policies.find((p) => p.number.toUpperCase() === number.trim().toUpperCase()) ?? null;
