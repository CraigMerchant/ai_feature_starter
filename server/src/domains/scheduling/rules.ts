import { WEEKDAYS } from "../../core/dates.js";
import { WORK_HOURS, WORK_LIMITS, type WorkType } from "./data.js";

/** One hour of forecast, as Open-Meteo gives it (local time, mph, mm, %). */
export interface ForecastHour {
  time: string; // "2026-12-03T08:00"
  gustMph: number;
  rainMm: number;
  rainChancePct: number;
  tempC: number;
}

export interface DayVerdict {
  date: string;
  weekday: string;
  workingDay: boolean;
  verdict: "Go" | "Marginal" | "No go";
  reasons: string[];
  /** The worst of each during working hours. */
  worst: { gustMph: number; rainMm: number; rainChancePct: number; minTempC: number };
}

/** Within this share of a limit counts as marginal. */
const MARGIN = 0.85;

/**
 * Applies the firm's safe working limits to one day's working hours. All the
 * judgement is here, in code: the model reports the verdicts, it doesn't make them.
 */
export function assessDay(date: string, hours: ForecastHour[], workType: WorkType): DayVerdict {
  const limits = WORK_LIMITS[workType];
  const working = hours.filter((h) => {
    const hour = Number(h.time.slice(11, 13));
    return h.time.startsWith(date) && hour >= WORK_HOURS.start && hour < WORK_HOURS.end;
  });
  const weekdayIndex = new Date(`${date}T12:00:00Z`).getUTCDay();
  const worst = {
    gustMph: Math.round(Math.max(...working.map((h) => h.gustMph))),
    rainMm: Math.max(...working.map((h) => h.rainMm)),
    rainChancePct: Math.max(...working.map((h) => h.rainChancePct)),
    minTempC: Math.round(Math.min(...working.map((h) => h.tempC)) * 10) / 10,
  };
  const stop: string[] = [];
  const close: string[] = [];

  if (worst.gustMph > limits.maxGustMph) stop.push(`gusts up to ${worst.gustMph} mph (limit ${limits.maxGustMph})`);
  else if (worst.gustMph > limits.maxGustMph * MARGIN)
    close.push(`gusts up to ${worst.gustMph} mph, close to the ${limits.maxGustMph} mph limit`);

  if (worst.rainMm > limits.maxHourlyRainMm)
    stop.push(`up to ${worst.rainMm} mm of rain in an hour (limit ${limits.maxHourlyRainMm} mm)`);
  if (limits.maxRainChancePct != null) {
    if (worst.rainChancePct >= limits.maxRainChancePct)
      stop.push(`${worst.rainChancePct}% chance of rain (limit ${limits.maxRainChancePct}%)`);
    else if (worst.rainChancePct >= limits.maxRainChancePct * MARGIN)
      close.push(`${worst.rainChancePct}% chance of rain, close to the ${limits.maxRainChancePct}% limit`);
  }

  if (worst.minTempC < limits.minTempC) stop.push(`as cold as ${worst.minTempC} °C (minimum ${limits.minTempC} °C)`);
  else if (worst.minTempC < limits.minTempC + 1)
    close.push(`as cold as ${worst.minTempC} °C, close to the ${limits.minTempC} °C minimum`);

  return {
    date,
    weekday: WEEKDAYS[weekdayIndex],
    workingDay: weekdayIndex >= 1 && weekdayIndex <= 5,
    verdict: !working.length ? "No go" : stop.length ? "No go" : close.length ? "Marginal" : "Go",
    reasons: working.length ? [...stop, ...close] : ["No forecast for working hours"],
    worst,
  };
}
