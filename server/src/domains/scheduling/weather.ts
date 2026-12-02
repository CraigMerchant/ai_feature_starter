import { fetchJson } from "../../core/http.js";
import { config } from "./config.js";
import type { ForecastHour } from "./rules.js";

// The Open-Meteo forecast API: free for non-commercial use, no key needed,
// data under CC BY 4.0, so answers credit it. https://open-meteo.com/en/docs

export const SOURCE = {
  name: "Open-Meteo",
  url: "https://open-meteo.com/",
  licence: "CC BY 4.0",
  credit: "Weather data by [Open-Meteo.com](https://open-meteo.com/)",
};

interface OpenMeteoReply {
  hourly: {
    time: string[];
    temperature_2m: number[];
    precipitation: number[];
    precipitation_probability: number[];
    wind_gusts_10m: number[];
  };
}

/** Hourly forecasts for a place, in UK local time, for up to 7 days from today. */
export async function hourlyForecast(latitude: number, longitude: number, days: number) {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    hourly: "temperature_2m,precipitation,precipitation_probability,wind_gusts_10m",
    wind_speed_unit: "mph",
    timezone: "Europe/London",
    forecast_days: String(days),
  });
  const key = config.openMeteoApiKey();
  if (key) params.set("apikey", key);
  // Forecasts update about hourly, so 30 minutes of caching costs nothing in accuracy.
  const reply = await fetchJson<OpenMeteoReply>(`${config.openMeteoUrl()}/v1/forecast?${params}`, {
    service: "The Open-Meteo weather forecast",
    cacheTtlMs: 30 * 60_000,
    timeoutMs: 6_000,
  });
  const h = reply.data.hourly;
  const hours: ForecastHour[] = h.time.map((time, i) => ({
    time,
    gustMph: h.wind_gusts_10m[i] ?? 0,
    rainMm: h.precipitation[i] ?? 0,
    rainChancePct: h.precipitation_probability[i] ?? 0,
    tempC: h.temperature_2m[i] ?? 0,
  }));
  return { hours, fetchedAt: reply.fetchedAt };
}
