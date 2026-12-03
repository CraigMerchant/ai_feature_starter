import { z } from "zod";
import { addDaysTo, ISO_DATE, todayIn } from "../../core/dates.js";
import { ExternalApiError, fetchJson } from "../../core/http.js";
import { defineTask } from "../../core/task.js";
import { defineTool, type Tool } from "../../core/tool.js";
import { allParks, atlas, fold } from "./api.js";
import { config } from "./config.js";
import { parkUrl } from "./links.js";
import { bestDays, getPark, getParkCalendar, searchRides } from "./tools.js";

// The trip planner: a task that turns a request ("3 days in May from Amsterdam,
// we love big coasters") into a day-by-day plan. It looks things up first: the
// starting point (Open-Meteo's geocoding), parks nearby (the ThemePark Atlas
// park list, by distance in code), which days each is open and how busy
// (the calendar), driving times between stops (OSRM), and rides that suit the
// group. Every fact in the plan comes from a tool; links and credits are added
// in code (finish).

const EARTH_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;
/** Straight-line distance between two points, in km. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

const findPlace = defineTool({
  name: "find_place",
  label: "Finding the place",
  description:
    "Finds a town, city or airport by name and gives its coordinates, for parks_near and travel_times. Returns the " +
    "best few matches, biggest first.",
  schema: z.object({
    name: z.string().min(2).max(80).describe("e.g. Amsterdam, Manchester Airport"),
    country: z.string().max(60).optional().describe("To pick between places with the same name"),
  }),
  run: async ({ name, country }) => {
    const params = new URLSearchParams({ name, count: "8", language: "en", format: "json" });
    const { data } = await fetchJson<{ results?: Record<string, any>[] }>(
      `${config.geocodingUrl()}/v1/search?${params}`,
      { service: "The place search", cacheTtlMs: 24 * 60 * 60_000, timeoutMs: 6_000 },
    );
    const places = (data.results ?? [])
      .filter((p) => !country || fold(p.country) === fold(country) || fold(p.country_code) === fold(country))
      .slice(0, 5)
      .map((p) => ({
        name: p.name,
        region: p.admin1 ?? null,
        country: p.country ?? null,
        latitude: p.latitude,
        longitude: p.longitude,
        population: p.population ?? null,
      }));
    return places.length ? { places } : { places, note: `No place called "${name}" found. Try another spelling.` };
  },
});

const parksNear = defineTool({
  name: "parks_near",
  label: "Finding parks nearby",
  description:
    "Lists operating theme parks within a distance of a point (from find_place), nearest first, with their roller " +
    "coaster and ride counts and parkSlug. Distances are straight-line; use travel_times for driving times.",
  schema: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    radiusKm: z.number().min(10).max(1000).default(250),
    minCoasters: z.number().int().min(0).default(0).describe("Only parks with at least this many roller coasters"),
    limit: z.number().int().min(1).max(20).default(12),
  }),
  run: async ({ latitude, longitude, radiusKm, minCoasters, limit }) => {
    const here = { lat: latitude, lon: longitude };
    const parks = (await allParks())
      .filter((p) => p.OperatingStatus === "Operating" && p.Latitude != null && p.Longitude != null)
      .filter((p) => (p.RollercoasterCount ?? 0) >= minCoasters)
      .map((p) => ({ p, km: distanceKm(here, { lat: p.Latitude!, lon: p.Longitude! }) }))
      .filter((x) => x.km <= radiusKm)
      .sort((a, b) => a.km - b.km);
    return {
      count: parks.length,
      parks: parks.slice(0, limit).map(({ p, km }) => ({
        parkSlug: p.Slug,
        name: p.Name,
        city: p.City,
        country: p.Country,
        distanceKm: Math.round(km),
        rollerCoasters: p.RollercoasterCount,
        rides: p.RideCount,
        url: parkUrl(p.Slug),
      })),
    };
  },
});

/** Road distance is roughly this much longer than straight-line, at about 80 km/h, when routing isn't available. */
const ROAD_FACTOR = 1.3;
const AVERAGE_KMH = 80;

const travelTimes = defineTool({
  name: "travel_times",
  label: "Working out driving times",
  description:
    "Gives driving times and distances along a route: from an optional starting point (from find_place), then " +
    "between parks in the order given. Use it for every travel time in a plan, and to try different orders.",
  schema: z.object({
    from: z
      .object({ name: z.string().max(80), latitude: z.number(), longitude: z.number() })
      .optional()
      .describe("Where the trip starts, e.g. a city or airport from find_place"),
    parkSlugs: z.array(z.string().max(100)).min(1).max(14).describe("Parks in the order they're visited"),
  }),
  run: async ({ from, parkSlugs }) => {
    const bySlug = new Map((await allParks()).map((p) => [p.Slug, p]));
    const unknown = parkSlugs.filter((s) => !bySlug.get(s)?.Latitude);
    if (unknown.length) return { error: `Unknown park: ${unknown.join(", ")}. Use parks_near or search_parks.` };
    const stops = [
      ...(from ? [{ name: from.name, lat: from.latitude, lon: from.longitude }] : []),
      ...parkSlugs.map((s) => {
        const p = bySlug.get(s)!;
        return { name: p.Name, lat: p.Latitude!, lon: p.Longitude! };
      }),
    ];
    if (stops.length < 2) return { legs: [], note: "Give a starting point or more than one park." };

    let legs: { from: string; to: string; minutes: number; km: number }[];
    let estimated = false;
    try {
      const coords = stops.map((s) => `${s.lon.toFixed(5)},${s.lat.toFixed(5)}`).join(";");
      const { data } = await fetchJson<{
        code: string;
        durations?: (number | null)[][];
        distances?: (number | null)[][];
      }>(`${config.osrmUrl()}/table/v1/driving/${coords}?annotations=duration,distance`, {
        service: "The route planner",
        cacheTtlMs: 24 * 60 * 60_000,
        timeoutMs: 8_000,
        retries: 1,
      });
      if (data.code !== "Ok" || !data.durations || !data.distances)
        throw new ExternalApiError("The route planner", data.code);
      legs = stops.slice(1).map((to, i) => {
        const seconds = data.durations![i][i + 1];
        const metres = data.distances![i][i + 1];
        if (seconds == null || metres == null) throw new ExternalApiError("The route planner", "no route");
        return { from: stops[i].name, to: to.name, minutes: Math.round(seconds / 60), km: Math.round(metres / 1000) };
      });
    } catch (err) {
      if (!(err instanceof ExternalApiError)) throw err;
      // Without routing, an estimate the plan must label as one.
      estimated = true;
      legs = stops.slice(1).map((to, i) => {
        const km = distanceKm(stops[i], to) * ROAD_FACTOR;
        return { from: stops[i].name, to: to.name, minutes: Math.round((km / AVERAGE_KMH) * 60), km: Math.round(km) };
      });
    }
    return {
      legs,
      totalMinutes: legs.reduce((a, l) => a + l.minutes, 0),
      ...(estimated
        ? {
            estimated: true,
            note: "The route planner isn't available, so these are rough estimates from straight-line distance. Say so in the plan.",
          }
        : { source: "OSRM, map data © OpenStreetMap contributors" }),
    };
  },
});

// The plan. Every field is described, because the model reads the descriptions.
const tripPlan = z.object({
  summary: z.string().max(600).describe("Two or three sentences: the shape of the trip and why these parks"),
  startingPoint: z.string().max(80).nullable().describe("Where the trip starts, if the request says"),
  days: z
    .array(
      z.object({
        date: z.string().regex(ISO_DATE).describe("YYYY-MM-DD"),
        park: z.string().max(100).describe("The park's name, or 'Rest day'"),
        parkSlug: z.string().max(100).nullable().describe("From the tools, exactly. null for a rest day"),
        hours: z.string().max(80).nullable().describe("Opening hours from the calendar, with its time zone"),
        crowd: z.string().max(120).nullable().describe("The calendar's predicted crowd level, as a prediction"),
        weather: z
          .string()
          .max(120)
          .nullable()
          .describe("From the calendar; say if it's a forecast or a climate average"),
        travel: z
          .string()
          .max(160)
          .nullable()
          .describe(
            "Getting there from the previous stop, from travel_times, e.g. '1 h 45 min, 162 km from Amsterdam'",
          ),
        highlights: z.array(z.string().max(100)).max(6).describe("Rides to do, from search_rides, that suit the group"),
        tip: z.string().max(300).nullable(),
      }),
    )
    .min(1)
    .max(14),
  notes: z
    .array(z.string().max(300))
    .max(8)
    .describe("Assumptions, parks considered and left out, closed days, and anything estimated or predicted"),
});

export type TripPlan = z.infer<typeof tripPlan>;

/** A Friday a few weeks from now, for example requests and eval cases that stay in the future. */
export function upcomingFriday(weeksAhead = 4, today = todayIn()): string {
  let d = addDaysTo(today, weeksAhead * 7);
  while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 5) d = addDaysTo(d, 1);
  return d;
}
const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** Every day of a plan is a day its park is open, or likely to be, by the calendar. */
export async function checkPlan(plan: TripPlan): Promise<{ score: number; comment: string }> {
  const problems: string[] = [];
  // Rest days have no park to check.
  const parkDays = plan.days.filter((d): d is typeof d & { parkSlug: string } => d.parkSlug !== null);
  for (const day of parkDays) {
    const cal = await atlas<{ Days?: { Status: string }[] }>(
      `/parks/${encodeURIComponent(day.parkSlug)}/calendar?from=${day.date}&to=${day.date}`,
      60,
    );
    const status = cal?.Days?.[0]?.Status;
    if (!status) problems.push(`${day.date} ${day.park}: no such park or day`);
    else if (status !== "open" && status !== "likely_open") problems.push(`${day.date} ${day.park}: ${status}`);
  }
  const dates = plan.days.map((d) => d.date);
  if (new Set(dates).size !== dates.length) problems.push("two plans for the same day");
  parkDays.slice(1).forEach((d) => {
    if (!d.travel) problems.push(`${d.date}: no travel to ${d.park}`);
  });
  const checks = Math.max(1, parkDays.length * 2);
  return {
    score: Math.max(0, (checks - problems.length) / checks),
    comment: problems.length ? problems.join("; ") : `All ${parkDays.length} park days are open days, with travel`,
  };
}

export function planTrip() {
  const friday = upcomingFriday();
  const sunday = addDaysTo(friday, 2);
  return defineTask({
    id: "plan_trip",
    name: "Plan a trip",
    description: "Say where you're starting, when, for how long and who's going. You get a day-by-day plan.",
    instructions: `You plan theme park trips, one park per day, from ThemePark Atlas data.

How to plan:
- Find the starting point with find_place, then nearby parks with parks_near. Prefer parks that suit the group:
  big coasters for thrill seekers, smaller parks and family rides for young children.
- Check every park you plan on the exact dates with get_park_calendar. Only plan a day at a park when it's "open"
  or "likely_open". If the request gives a month rather than dates, use best_days to pick quiet open days.
- Get every driving time from travel_times, in the order of the plan, from the starting point. Try another order if
  the drives are long. Never estimate a time yourself; if travel_times says its times are estimates, say so.
- Pick highlights with search_rides for each park: roller coasters for thrill seekers; for children, use
  childHeightCm with their height. If you only know a child's age, say in the notes that height limits apply.
- If the request leaves something out (dates, length, starting point), choose something sensible and say what you
  assumed in the notes. Plan at most 14 days. On a long trip, rest days are fine: give them parkSlug null.
- Crowd levels are predictions, and weather is a forecast near the date and a climate average further out: say which.`,
    output: tripPlan,
    tools: [findPlace, parksNear, travelTimes, getParkCalendar, bestDays, searchRides, getPark] as unknown as Tool[],
    // A plan takes many look-ups and a long answer, so it gets more room than a question.
    // Two weeks in Orlando is the biggest example: many parks to check, and a long plan to write.
    limits: { maxIterations: 18, timeoutMs: 180_000, maxTokens: 250_000, maxOutputTokens: 8_000 },
    // Links and data credits come from code, not the model.
    // Links only for parks that exist, so a made-up slug never becomes a link.
    finish: async (plan) => {
      const known = new Set((await allParks()).map((p) => p.Slug));
      return {
        ...plan,
        days: plan.days.map((d) => ({ ...d, link: d.parkSlug && known.has(d.parkSlug) ? parkUrl(d.parkSlug) : null })),
        notes: [
          ...plan.notes,
          "Data: parks, opening days and crowds from ThemePark Atlas; weather by Open-Meteo.com; driving times by OSRM, map data © OpenStreetMap contributors.",
        ],
      };
    },
    ui: {
      inputLabel: "Your trip",
      placeholder: "e.g. 3 days in late May from Amsterdam, two adults who love big coasters",
      examples: [
        {
          label: "Coaster weekend",
          input: `A long weekend from ${longDate(friday)} to ${longDate(sunday)}, starting in Amsterdam. Two adults who love big roller coasters. We're driving.`,
        },
        {
          label: "Family trip",
          input: `Two days with our kids (6 and 9, about 115 cm and 130 cm tall) starting from London, from ${longDate(friday)}. Not too much driving.`,
        },
        {
          label: "Germany road trip",
          input: `Four days of the best coasters in Germany, flying into Frankfurt on ${longDate(friday)}.`,
        },
        {
          label: "Two weeks in Orlando",
          input: `Two weeks in Orlando, Florida from ${longDate(friday)} to ${longDate(addDaysTo(friday, 13))}, staying in Kissimmee with a hire car. Two adults and a 14-year-old who love roller coasters. We'd like a few rest days, and to see the Disney and Universal parks.`,
        },
      ],
      fieldLabels: {
        summary: "Plan",
        startingPoint: "Starting from",
        days: "Days",
        notes: "Notes",
        date: "Date",
        park: "Park",
        hours: "Hours",
        crowd: "Crowds",
        weather: "Weather",
        travel: "Getting there",
        highlights: "Highlights",
        tip: "Tip",
        link: "More",
      },
    },
    maxInputChars: 1_000,
    evals: {
      datasetName: "themeparkatlas-trip-evals",
      buildExamples: async () => [
        {
          inputs: {
            input: `A long weekend from ${longDate(friday)} to ${longDate(sunday)}, starting in Amsterdam. Two adults who love big roller coasters.`,
          },
          outputs: {
            caseId: "coaster-weekend",
            expected: { startingPoint: "Amsterdam" },
            criterion: `Plans 3 days, ${friday} to ${sunday}, at parks within a sensible drive of Amsterdam, with roller coasters as highlights.`,
          },
        },
        {
          inputs: {
            input: `Two days with kids who are 115 cm and 130 cm tall, starting from London, from ${longDate(friday)}.`,
          },
          outputs: {
            caseId: "family",
            expected: {},
            criterion:
              "Plans 2 days, with highlights a 115 cm child can ride, or says which ones need the taller child, and keeps drives short.",
          },
        },
        {
          inputs: { input: "We'd like to go to some theme parks." },
          outputs: {
            caseId: "vague",
            expected: {},
            criterion:
              "Makes a sensible short plan anyway, and says in the notes what it assumed (dates, place, length).",
          },
        },
      ],
      grade: checkPlan,
    },
  });
}
