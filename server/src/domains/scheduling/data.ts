// Made-up jobs for a made-up roofing firm, Northgate Roofing, and the firm's
// safe working limits. The limits are applied in code (rules.ts), not by the
// model, and docs/safe-working-limits.md says the same in words; a test checks
// the two agree.

export type WorkType = "pitched" | "flat" | "mortar";

export interface WorkLimits {
  label: string;
  /** Stop above this wind gust, in mph. */
  maxGustMph: number;
  /** Stop if any hour has more rain than this, in mm. */
  maxHourlyRainMm: number;
  /** Stop if the chance of rain in any hour reaches this, in %. Leave out for no limit. */
  maxRainChancePct?: number;
  /** Stop below this temperature, in °C. */
  minTempC: number;
}

export const WORK_LIMITS: Record<WorkType, WorkLimits> = {
  pitched: { label: "Pitched roofs: tiles or slates", maxGustMph: 30, maxHourlyRainMm: 2, minTempC: 0 },
  flat: {
    label: "Flat roofs: torch-on felt",
    maxGustMph: 23,
    maxHourlyRainMm: 0.1,
    maxRainChancePct: 40,
    minTempC: 5,
  },
  mortar: { label: "Mortar work: ridge tiles, chimney repointing", maxGustMph: 30, maxHourlyRainMm: 0.5, minTempC: 3 },
};

/** Hours worked on site, local time: 08:00 to 16:00. */
export const WORK_HOURS = { start: 8, end: 16 };

export interface Job {
  id: string;
  town: string;
  site: string;
  latitude: number;
  longitude: number;
  workType: WorkType;
  description: string;
  crew: string;
  daysNeeded: number;
  /** Roofs left open under temporary covers come first when the weather is marginal. */
  roofOpen: boolean;
}

export const jobs: Job[] = [
  {
    id: "J-101",
    town: "Harrogate",
    site: "Valley Drive",
    latitude: 53.9921,
    longitude: -1.5418,
    workType: "pitched",
    description: "Re-tile the rear slope of a semi-detached house",
    crew: "Crew A (Sam and Priya)",
    daysNeeded: 3,
    roofOpen: true,
  },
  {
    id: "J-102",
    town: "Leeds",
    site: "Otley Road",
    latitude: 53.8008,
    longitude: -1.5491,
    workType: "flat",
    description: "New torch-on felt roof on a garage extension",
    crew: "Crew B (Jordan and Lee)",
    daysNeeded: 1,
    roofOpen: false,
  },
  {
    id: "J-103",
    town: "York",
    site: "Bootham",
    latitude: 53.959,
    longitude: -1.0815,
    workType: "mortar",
    description: "Repoint a chimney stack",
    crew: "Crew A (Sam and Priya)",
    daysNeeded: 1,
    roofOpen: false,
  },
  {
    id: "J-104",
    town: "Whitby",
    site: "West Cliff",
    latitude: 54.4858,
    longitude: -0.6206,
    workType: "mortar",
    description: "Re-bed ridge tiles on an exposed cliff-top terrace",
    crew: "Crew B (Jordan and Lee)",
    daysNeeded: 2,
    roofOpen: false,
  },
];

export const findJob = (id: string) => jobs.find((j) => j.id.toUpperCase() === id.trim().toUpperCase()) ?? null;
