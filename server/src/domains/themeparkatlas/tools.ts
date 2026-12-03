import { z } from "zod";
import { ISO_DATE, todayIn, WEEKDAYS } from "../../core/dates.js";
import { defineTool, type Tool } from "../../core/tool.js";
import { allParks, allRides, atlas, fold, mapLimited, parksById, type Park, type Ride } from "./api.js";
import { parkUrl, rideUrl } from "./links.js";

// Every tool reads the public ThemePark Atlas API. Counts, rankings and
// comparisons are worked out here in code from the API's data; the model only
// chooses the tool and its arguments.

const operating = (x: { OperatingStatus: string | null }) => x.OperatingStatus === "Operating";
const slug = z.string().min(1).max(100);

/** A park as tools return it. */
const parkSummary = (p: Park) => ({
  parkSlug: p.Slug,
  name: p.Name,
  resort: p.Resort,
  city: p.City,
  country: p.Country,
  rides: p.RideCount,
  rollerCoasters: p.RollercoasterCount,
  annualVisitors: p.AnnualVisitors,
  url: parkUrl(p.Slug),
});

export const searchParks = defineTool({
  name: "search_parks",
  label: "Searching parks",
  description:
    "Finds theme parks by name or country, sorted by popularity, number of roller coasters or rides, or visitors. " +
    "Returns each park's parkSlug, which the other park tools take.",
  schema: z.object({
    name: z.string().optional().describe("Part of the park's or resort's name"),
    country: z.string().optional().describe("Country name in English, e.g. Germany, United Kingdom"),
    sortBy: z.enum(["popularity", "coasters", "rides", "visitors", "name"]).default("popularity"),
    limit: z.number().int().min(1).max(25).default(10),
  }),
  run: async ({ name, country, sortBy, limit }) => {
    const parks = (await allParks())
      .filter(operating)
      .filter((p) => !name || fold(`${p.Name} ${p.Resort}`).includes(fold(name)))
      .filter((p) => !country || fold(p.Country) === fold(country) || fold(p.CountryCode) === fold(country));
    const by: Record<typeof sortBy, (a: Park, b: Park) => number> = {
      popularity: (a, b) => (a.PopularityRank ?? 9999) - (b.PopularityRank ?? 9999),
      coasters: (a, b) => (b.RollercoasterCount ?? 0) - (a.RollercoasterCount ?? 0),
      rides: (a, b) => (b.RideCount ?? 0) - (a.RideCount ?? 0),
      visitors: (a, b) => (b.AnnualVisitors ?? 0) - (a.AnnualVisitors ?? 0),
      name: (a, b) => a.Name.localeCompare(b.Name),
    };
    parks.sort(by[sortBy]);
    return { count: parks.length, parks: parks.slice(0, limit).map(parkSummary) };
  },
});

export const getPark = defineTool({
  name: "get_park",
  label: "Looking up the park",
  description:
    "Gets one park's details: location, operator, opening year, size, visitors, whether it's seasonal, themed " +
    "areas, and its rides with type, thrill level and minimum height.",
  schema: z.object({ parkSlug: slug }),
  run: async ({ parkSlug }) => {
    const p = await atlas<Record<string, any>>(`/parks/${encodeURIComponent(parkSlug)}`, 360);
    if (!p) return { error: `No park "${parkSlug}". Use search_parks to find its parkSlug.` };
    return {
      name: p.Name,
      resort: p.Resort,
      city: p.City,
      country: p.Country,
      operator: p.Operator?.Name ?? p.Operator ?? null,
      openingYear: p.OpeningYear,
      areaHectares: p.AreaHectares,
      annualVisitors: p.AnnualVisitors,
      seasonal: p.IsSeasonal,
      website: p.WebsiteURL,
      themedAreas: p.ThemedAreas,
      rides: (p.Rides ?? []).map((r: Record<string, any>) => ({
        rideSlug: r.Slug,
        name: r.Name,
        type: r.RideType,
        coaster: r.CoasterType ?? null,
        thrill: r.ThrillLevel,
        minimumHeightCm: r.MinimumHeight,
        singleRider: r.SingleRider,
        url: rideUrl(p.Slug, r.Slug),
      })),
      url: parkUrl(p.Slug),
    };
  },
});

export const searchRides = defineTool({
  name: "search_rides",
  label: "Searching rides",
  description:
    "Finds operating rides by park, name, kind (roller coasters, water rides, dark rides), coaster type, thrill " +
    "level, or a child's height (rides with a minimum height at or below it). Returns each ride's rideSlug.",
  schema: z.object({
    parkSlug: slug.optional(),
    name: z.string().optional().describe("Part of the ride's name"),
    kind: z.enum(["any", "roller-coaster", "water", "dark"]).default("any"),
    coasterType: z.enum(["Steel", "Wooden", "Hybrid"]).optional(),
    thrillLevel: z.enum(["VeryLow", "Low", "Medium", "High", "VeryHigh"]).optional(),
    childHeightCm: z.number().int().min(50).max(200).optional().describe("Only rides this tall a child can go on"),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  run: async ({ parkSlug, name, kind, coasterType, thrillLevel, childHeightCm, limit }) => {
    const parks = await parksById();
    const park = parkSlug ? [...parks.values()].find((p) => p.Slug === parkSlug) : null;
    if (parkSlug && !park) return { error: `No park "${parkSlug}". Use search_parks to find its parkSlug.` };
    const rides = (await allRides())
      .filter(operating)
      .filter((r) => !park || r.ThemeParksID === park.ID)
      .filter((r) => !name || fold(r.Name).includes(fold(name)))
      .filter(
        (r) =>
          kind === "any" ||
          (kind === "roller-coaster" && r.IsRollercoaster) ||
          (kind === "water" && r.IsWaterRide) ||
          (kind === "dark" && r.IsDarkRide),
      )
      .filter((r) => !coasterType || r.CoasterType === coasterType)
      .filter((r) => !thrillLevel || r.ThrillLevel === thrillLevel)
      .filter((r) => childHeightCm == null || (r.MinimumHeight ?? 0) <= childHeightCm);
    return {
      count: rides.length,
      rides: rides.slice(0, limit).map((r) => {
        const p = parks.get(r.ThemeParksID);
        return {
          rideSlug: r.Slug,
          name: r.Name,
          park: p?.Name ?? null,
          type: r.RideType,
          thrill: r.ThrillLevel,
          minimumHeightCm: r.MinimumHeight,
          url: rideUrl(p?.Slug, r.Slug),
        };
      }),
    };
  },
});

type RideDetail = Record<string, any> & { Details?: Record<string, any> };
const rideDetail = (rideSlug: string) => atlas<RideDetail>(`/rides/${encodeURIComponent(rideSlug)}`, 24 * 60);

export const getRide = defineTool({
  name: "get_ride",
  label: "Looking up the ride",
  description:
    "Gets one ride's details: stats for coasters (height, speed, length, drop, inversions), manufacturer, " +
    "opening year, height limits, single rider, virtual queue and accessibility, and a description.",
  schema: z.object({ rideSlug: slug }),
  run: async ({ rideSlug }) => {
    const r = await rideDetail(rideSlug);
    if (!r) return { error: `No ride "${rideSlug}". Use search_rides to find its rideSlug.` };
    const d = r.Details ?? {};
    return {
      name: r.Name,
      park: r.ThemeParkName,
      country: r.ThemeParkCountry,
      type: r.RideType,
      coasterType: r.CoasterType,
      manufacturer: r.Manufacturer,
      model: d.Model,
      openingYear: r.OpeningYear,
      status: r.OperatingStatus,
      heightM: d.HeightM,
      maxSpeedKmh: d.MaxSpeedKmh,
      trackLengthM: d.TrackLengthM,
      maxDropM: d.MaxDropM,
      inversions: d.Inversions,
      launches: d.Launches,
      durationSeconds: d.DurationSeconds,
      minimumHeightCm: r.MinimumHeight,
      maximumHeightCm: d.MaximumHeightCm,
      singleRider: d.SingleRider,
      virtualQueue: d.VirtualQueue,
      wheelchairAccessible: d.WheelchairAccessible,
      description: typeof d.Description === "string" ? d.Description.slice(0, 800) : null,
      url: rideUrl(r.ThemeParkSlug, r.Slug),
    };
  },
});

// Each stat, its field on a ride's details, and the worldwide records list that ranks it.
const STATS = {
  height: { field: "HeightM", unit: "m", record: "tallest", woodenRecord: "tallest-wooden" },
  speed: { field: "MaxSpeedKmh", unit: "km/h", record: "fastest", woodenRecord: "fastest-wooden" },
  length: { field: "TrackLengthM", unit: "m", record: "longest", woodenRecord: "longest-wooden" },
  drop: { field: "MaxDropM", unit: "m", record: "drop", woodenRecord: null },
  inversions: { field: "Inversions", unit: "inversions", record: "inversions", woodenRecord: null },
} as const;

/** Coasters in one country or park, ranked by fetching each one's stats (a few at a time, cached for a day). */
const MAX_FAN_OUT = 150;

export const rankCoasters = defineTool({
  name: "rank_coasters",
  label: "Ranking roller coasters",
  description:
    "Ranks operating roller coasters by height, speed, length, drop or inversions: worldwide (from the records " +
    "lists), or in one country or park. Use it for questions like 'the fastest coaster in Germany'.",
  schema: z.object({
    stat: z.enum(["height", "speed", "length", "drop", "inversions"]),
    country: z.string().optional().describe("Country name in English"),
    parkSlug: slug.optional(),
    coasterType: z.enum(["Steel", "Wooden", "Hybrid"]).optional(),
    limit: z.number().int().min(1).max(10).default(5),
  }),
  run: async ({ stat, country, parkSlug, coasterType, limit }) => {
    const s = STATS[stat];

    // Worldwide: the records lists already rank them.
    if (!country && !parkSlug) {
      const key = coasterType === "Wooden" ? s.woodenRecord : coasterType ? null : s.record;
      if (!key) return { error: `There's no worldwide ${coasterType} list for ${stat}. Name a country or park.` };
      const records = await atlas<{ Sections: Record<string, any>[] }>("/hubs/records", 6 * 60);
      const section = records?.Sections.find((x) => x.Key === key);
      if (!section) return { error: "The records list isn't available right now." };
      return {
        scope: "worldwide",
        list: section.Title,
        measure: section.Measure,
        unit: section.Unit,
        coasters: section.Entries.slice(0, limit).map((e: Record<string, any>) => ({
          rank: e.Rank,
          name: e.Name,
          park: e.Park,
          country: e.Country,
          value: e.Value,
          url: rideUrl(e.Ride?.ThemeParkSlug, e.Ride?.Slug),
        })),
      };
    }

    // A country or a park: rank its coasters from each one's stats.
    const parks = await parksById();
    const inScope = (p: Park | undefined) =>
      !!p && (!parkSlug || p.Slug === parkSlug) && (!country || fold(p.Country) === fold(country));
    const candidates = (await allRides()).filter(
      (r: Ride) =>
        r.IsRollercoaster &&
        operating(r) &&
        (!coasterType || r.CoasterType === coasterType) &&
        inScope(parks.get(r.ThemeParksID)),
    );
    if (!candidates.length)
      return { count: 0, coasters: [], note: "No operating coasters match. Check the country name or parkSlug." };
    if (candidates.length > MAX_FAN_OUT)
      return { error: `That's ${candidates.length} coasters, too many to compare at once. Narrow it to a park.` };
    const details = await mapLimited(candidates, 8, (r) => rideDetail(r.Slug));
    const ranked = candidates
      .map((r, i) => ({ r, value: details[i]?.Details?.[s.field] as number | null | undefined }))
      .filter((x) => typeof x.value === "number")
      .sort((a, b) => b.value! - a.value!);
    return {
      scope: parkSlug ?? country,
      unit: s.unit,
      compared: ranked.length,
      withoutThisStat: candidates.length - ranked.length,
      coasters: ranked.slice(0, limit).map(({ r, value }, i) => {
        const p = parks.get(r.ThemeParksID);
        return { rank: i + 1, name: r.Name, park: p?.Name, value, url: rideUrl(p?.Slug, r.Slug) };
      }),
    };
  },
});

export const countryStats = defineTool({
  name: "country_stats",
  label: "Counting by country",
  description:
    "Counts operating parks, rides and roller coasters per country, ranked by roller coasters. Give a country to " +
    "get its numbers and its parks with the most coasters.",
  schema: z.object({
    country: z.string().optional().describe("Country name in English"),
    limit: z.number().int().min(1).max(50).default(10),
  }),
  run: async ({ country, limit }) => {
    const parks = (await allParks()).filter(operating);
    const byPark = new Map(parks.map((p) => [p.ID, p]));
    const totals = new Map<string, { country: string; parks: number; rides: number; rollerCoasters: number }>();
    for (const p of parks) {
      const t = totals.get(p.Country ?? "Unknown") ?? {
        country: p.Country ?? "Unknown",
        parks: 0,
        rides: 0,
        rollerCoasters: 0,
      };
      t.parks++;
      totals.set(t.country, t);
    }
    for (const r of (await allRides()).filter(operating)) {
      const p = byPark.get(r.ThemeParksID);
      if (!p) continue;
      const t = totals.get(p.Country ?? "Unknown")!;
      t.rides++;
      if (r.IsRollercoaster) t.rollerCoasters++;
    }
    const ranked = [...totals.values()].sort((a, b) => b.rollerCoasters - a.rollerCoasters);
    if (!country) return { countries: ranked.slice(0, limit) };
    const one = ranked.find((t) => fold(t.country) === fold(country));
    if (!one) return { error: `No parks in "${country}".`, countries: ranked.map((t) => t.country) };
    return {
      ...one,
      rank: ranked.indexOf(one) + 1,
      topParks: parks
        .filter((p) => p.Country === one.country)
        .sort((a, b) => (b.RollercoasterCount ?? 0) - (a.RollercoasterCount ?? 0))
        .slice(0, limit)
        .map(parkSummary),
    };
  },
});

/** A calendar day as tools return it. */
const day = (d: Record<string, any>) => ({
  date: d.Date,
  weekday: WEEKDAYS[new Date(`${d.Date}T12:00:00Z`).getUTCDay()],
  status: d.Status,
  hours: d.Hours ? `${d.Hours.Opens}–${d.Hours.Closes} (${d.Hours.TimeZone})` : null,
  crowd: d.Crowd ? { level: d.Crowd.Level, label: d.Crowd.Label, confidence: d.Crowd.Confidence } : null,
  weather: d.Weather
    ? {
        kind: d.Weather.Kind,
        summary: d.Weather.Summary,
        highC: d.Weather.HighC,
        lowC: d.Weather.LowC,
        rainChancePct: d.Weather.RainChancePct,
      }
    : null,
  events: (d.Events ?? []).map((e: Record<string, any>) => e.Name),
  holidays: (d.Holidays ?? []).map((h: Record<string, any>) => h.Name ?? h),
});

export const getParkCalendar = defineTool({
  name: "get_park_calendar",
  label: "Checking opening days",
  description:
    "Gets a park's calendar for up to 31 days: open or closed, hours, predicted crowd level and its confidence, " +
    "weather (forecast near the date, climate average further out), events and school holidays.",
  schema: z.object({
    parkSlug: slug,
    from: z.string().regex(ISO_DATE).optional().describe("YYYY-MM-DD, default today"),
    days: z.number().int().min(1).max(31).default(7),
  }),
  run: async ({ parkSlug, from, days }) => {
    const start = from ?? todayIn();
    const to = new Date(Date.parse(start) + (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const cal = await atlas<Record<string, any>>(
      `/parks/${encodeURIComponent(parkSlug)}/calendar?from=${start}&to=${to}`,
      60,
    );
    if (!cal) return { error: `No calendar for "${parkSlug}". Use search_parks to find its parkSlug.` };
    return {
      park: cal.Park?.Name,
      days: (cal.Days ?? []).map(day),
      sources: (cal.Sources ?? []).map((s: Record<string, any>) => ({ text: s.Text, url: s.URL })),
      url: parkUrl(parkSlug),
    };
  },
});

export const bestDays = defineTool({
  name: "best_days",
  label: "Finding the best days",
  description: "Finds the best days to visit a park in one month: open days with the lowest predicted crowds.",
  schema: z.object({
    parkSlug: slug,
    month: z.string().regex(/^\d{4}-\d{2}$/, "Use YYYY-MM"),
    limit: z.number().int().min(1).max(10).default(5),
  }),
  run: async ({ parkSlug, month, limit }) => {
    const r = await atlas<Record<string, any>>(
      `/parks/${encodeURIComponent(parkSlug)}/best-days?month=${month}&limit=${limit}`,
      60,
    );
    if (!r) return { error: `No calendar for "${parkSlug}".` };
    return {
      park: r.Park?.Name,
      month: r.Month,
      days: (r.Days ?? []).map(day),
      sources: (r.Sources ?? []).map((s: Record<string, any>) => ({ text: s.Text, url: s.URL })),
    };
  },
});

export const getQueueTimes = defineTool({
  name: "get_queue_times",
  label: "Checking live queue times",
  description:
    "Gets the current posted queue times at one park: each ride's status and standby wait, with single rider and " +
    "paid queue waits where the park has them. Only fresh readings count as live. The result includes a source " +
    "credit that must be shown with any queue times.",
  schema: z.object({
    parkSlug: slug,
    coastersOnly: z.boolean().default(false),
    rideName: z.string().optional().describe("Part of a ride name, to get one ride's queue"),
  }),
  run: async ({ parkSlug, coastersOnly, rideName }) => {
    const q = await atlas<Record<string, any>>(`/parks/${encodeURIComponent(parkSlug)}/queues`, 1);
    if (!q) return { error: `No live queue data for "${parkSlug}".` };
    const coasters = new Set((await allRides()).filter((r) => r.IsRollercoaster).map((r) => String(r.ID)));
    const rides = (q.Rides ?? [])
      .filter((r: Record<string, any>) => !coastersOnly || coasters.has(String(r.RideID)))
      .filter((r: Record<string, any>) => !rideName || fold(r.Name).includes(fold(rideName)))
      .map((r: Record<string, any>) => ({
        name: r.Name,
        status: r.Status,
        live: r.IsFresh,
        standbyMinutes: r.IsFresh ? r.StandbyMinutes : null,
        trend: r.IsFresh ? r.StandbyTrend : null,
        singleRiderMinutes: r.IsFresh ? r.SingleRiderMinutes : null,
        paidStandbyMinutes: r.IsFresh ? r.PaidStandbyMinutes : null,
        updatedAt: r.UpdatedAt,
        url: rideUrl(parkSlug, r.Slug),
      }))
      .sort(
        (a: { standbyMinutes: number | null }, b: { standbyMinutes: number | null }) =>
          (b.standbyMinutes ?? -1) - (a.standbyMinutes ?? -1),
      );
    return {
      park: q.Park?.Name ?? parkSlug,
      timeZone: q.Park?.TimeZone ?? null,
      rides,
      credit: q.Source ? { text: q.Source.AttributionText, url: q.Source.AttributionURL } : null,
    };
  },
});

export const getTypicalWaits = defineTool({
  name: "get_typical_waits",
  label: "Checking typical waits",
  description:
    "Gets a ride's typical standby wait through the day, from recorded queue history over recent weeks: the " +
    "median and a busy-day (90th percentile) wait for each part of the day, and the quietest and busiest times.",
  schema: z.object({
    rideSlug: slug,
    weekday: z.enum(WEEKDAYS).optional().describe("Only this day of the week"),
  }),
  run: async ({ rideSlug, weekday }) => {
    const w = weekday ? `?weekday=${WEEKDAYS.indexOf(weekday)}` : "";
    const t = await atlas<Record<string, any>>(`/rides/${encodeURIComponent(rideSlug)}/queues/typical${w}`, 60);
    if (!t) return { error: `No queue history for "${rideSlug}".` };
    const slots = (t.Slots ?? []) as { Time: string; MedianMinutes: number; P90Minutes: number; Days: number }[];
    if (!slots.length) return { ride: t.Ride?.Name, note: "Not enough recorded history for that." };
    // Ties on the median are broken by the busy-day wait.
    const sorted = [...slots].sort((a, b) => a.MedianMinutes - b.MedianMinutes || a.P90Minutes - b.P90Minutes);
    return {
      ride: t.Ride?.Name,
      park: t.Park?.Name,
      timeZone: t.Park?.TimeZone,
      weekday: weekday ?? "any day",
      weeksOfHistory: t.Weeks,
      quietest: { time: sorted[0].Time, medianMinutes: sorted[0].MedianMinutes, busyDayMinutes: sorted[0].P90Minutes },
      busiest: {
        time: sorted.at(-1)!.Time,
        medianMinutes: sorted.at(-1)!.MedianMinutes,
        busyDayMinutes: sorted.at(-1)!.P90Minutes,
      },
      // Hourly, to keep the answer short.
      byHour: slots
        .filter((s) => s.Time.endsWith(":00"))
        .map((s) => ({ time: s.Time, medianMinutes: s.MedianMinutes, busyDayMinutes: s.P90Minutes })),
      credit: t.Source ? { text: t.Source.AttributionText, url: t.Source.AttributionURL } : null,
      url: rideUrl(t.Park?.Slug, t.Ride?.Slug),
    };
  },
});

export const tools = [
  searchParks,
  getPark,
  searchRides,
  getRide,
  rankCoasters,
  countryStats,
  getParkCalendar,
  bestDays,
  getQueueTimes,
  getTypicalWaits,
] as unknown as Tool[];
