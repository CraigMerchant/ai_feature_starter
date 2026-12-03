import { ExternalApiError, fetchJson } from "../../core/http.js";
import { config } from "./config.js";

// The public ThemePark Atlas API (https://api.themeparkatlas.app), called
// through the core's fetchJson(): timeouts, retries and a cache. The whole
// park and ride lists are small enough to fetch once an hour and filter in
// code; live data, such as queue times, is cached for a minute at most.

export interface Park {
  ID: number;
  Slug: string;
  Name: string;
  Resort: string | null;
  Country: string | null;
  CountryCode: string | null;
  City: string | null;
  Region: string | null;
  Latitude: number | null;
  Longitude: number | null;
  ParkType: string | null;
  OperatingStatus: string | null;
  AnnualVisitors: number | null;
  AttendanceRank: number | null;
  PopularityRank: number | null;
  RideCount: number | null;
  RollercoasterCount: number | null;
}

export interface Ride {
  ID: number;
  Slug: string;
  ThemeParksID: number;
  Name: string;
  RideType: string | null;
  MinimumHeight: number | null;
  IsRollercoaster: boolean;
  CoasterType: string | null;
  IsWaterRide: boolean;
  IsDarkRide: boolean;
  ThrillLevel: string | null;
  OperatingStatus: string | null;
}

const MINUTE = 60_000;

/** GETs a path from the API. A 404 comes back as null, so tools can say "not found". */
export async function atlas<T>(path: string, cacheMinutes: number): Promise<T | null> {
  try {
    const reply = await fetchJson<T>(`${config.apiUrl()}${path}`, {
      service: "The ThemePark Atlas API",
      cacheTtlMs: cacheMinutes * MINUTE,
      timeoutMs: 8_000,
    });
    return reply.data;
  } catch (err) {
    if (err instanceof ExternalApiError && err.status === 404) return null;
    throw err;
  }
}

export const allParks = async () => (await atlas<Park[]>("/parks", 60)) ?? [];
export const allRides = async () => (await atlas<Ride[]>("/rides", 60)) ?? [];

export async function parksById() {
  return new Map((await allParks()).map((p) => [p.ID, p]));
}

/** Runs fn over items, a few at a time, so a fan-out doesn't flood the API. */
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Lower-case without accents, for matching names the way people type them. */
export const fold = (s: string | null | undefined) => (s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
