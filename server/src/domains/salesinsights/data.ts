// Made-up monthly sales for a made-up wholesale coffee roaster, Cobalt Coffee
// Roasters. Generated from a fixed seed, so the numbers are the same on every
// run and eval answers can be computed exactly.

export const REGIONS = ["Scotland", "North England", "Midlands", "London", "South West"] as const;
export const CHANNELS = ["Cafés", "Retail", "Online"] as const;
export const PRODUCT_LINES = ["Espresso blends", "Single origin", "Decaf", "Equipment"] as const;
export const MEASURES = ["revenue", "units", "orders", "average_order_value"] as const;
export const DIMENSIONS = ["month", "quarter", "year", "region", "channel", "product_line"] as const;

export type Region = (typeof REGIONS)[number];
export type Channel = (typeof CHANNELS)[number];
export type ProductLine = (typeof PRODUCT_LINES)[number];
export type Measure = (typeof MEASURES)[number];
export type Dimension = (typeof DIMENSIONS)[number];

export interface SalesRow {
  month: string; // YYYY-MM
  region: Region;
  channel: Channel;
  productLine: ProductLine;
  revenue: number; // £
  units: number;
  orders: number;
}

export const FIRST_MONTH = "2025-01";
export const LAST_MONTH = "2026-11";

// A small seeded random number generator (mulberry32).
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

export const addMonths = (month: string, n: number) => {
  const [y, m] = month.split("-").map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};

const REGION_SIZE: Record<Region, number> = {
  Scotland: 0.7,
  "North England": 1.1,
  Midlands: 0.9,
  London: 1.6,
  "South West": 0.8,
};
const CHANNEL_BASE: Record<Channel, number> = { Cafés: 9000, Retail: 5000, Online: 2600 };
// Monthly growth: online grows fastest, retail is flat, cafés grow slowly.
const CHANNEL_GROWTH: Record<Channel, number> = { Cafés: 0.006, Retail: 0.0, Online: 0.03 };
const PRODUCT_SHARE: Record<ProductLine, number> = {
  "Espresso blends": 0.48,
  "Single origin": 0.27,
  Decaf: 0.09,
  Equipment: 0.16,
};
const UNIT_PRICE: Record<ProductLine, Record<Channel, number>> = {
  "Espresso blends": { Cafés: 18, Retail: 7.5, Online: 9 },
  "Single origin": { Cafés: 24, Retail: 9.5, Online: 11 },
  Decaf: { Cafés: 19, Retail: 7.5, Online: 9 },
  Equipment: { Cafés: 140, Retail: 45, Online: 55 },
};
const UNITS_PER_ORDER: Record<Channel, number> = { Cafés: 14, Retail: 40, Online: 2.2 };
// Busy in the run-up to Christmas, quiet in August.
const SEASON = [0.95, 0.9, 0.97, 1.0, 1.02, 1.0, 0.96, 0.88, 1.03, 1.06, 1.12, 1.25];

function generate(): SalesRow[] {
  const rand = random(20261202);
  const rows: SalesRow[] = [];
  monthsBetween(FIRST_MONTH, LAST_MONTH).forEach((month, i) => {
    const season = SEASON[Number(month.slice(5)) - 1];
    for (const region of REGIONS) {
      for (const channel of CHANNELS) {
        for (const productLine of PRODUCT_LINES) {
          const noise = 0.9 + rand() * 0.2;
          const revenue = Math.round(
            CHANNEL_BASE[channel] *
              REGION_SIZE[region] *
              PRODUCT_SHARE[productLine] *
              season *
              (1 + CHANNEL_GROWTH[channel]) ** i *
              noise,
          );
          const units = Math.max(1, Math.round(revenue / UNIT_PRICE[productLine][channel]));
          const orders = Math.max(1, Math.round(units / UNITS_PER_ORDER[channel]));
          rows.push({ month, region, channel, productLine, revenue, units, orders });
        }
      }
    }
  });
  return rows;
}

export const sales = generate();

export interface SalesQuery {
  measure: Measure;
  groupBy: Dimension[];
  regions?: Region[];
  channels?: Channel[];
  productLines?: ProductLine[];
  from: string;
  to: string;
  compare: "none" | "previous_period" | "same_period_last_year";
}

const keyOf = (row: SalesRow, dim: Dimension): string => {
  switch (dim) {
    case "month":
      return row.month;
    case "quarter":
      return `${row.month.slice(0, 4)}-Q${Math.ceil(Number(row.month.slice(5)) / 3)}`;
    case "year":
      return row.month.slice(0, 4);
    case "region":
      return row.region;
    case "channel":
      return row.channel;
    case "product_line":
      return row.productLine;
  }
};

function aggregate(q: SalesQuery, from: string, to: string) {
  const groups = new Map<string, { key: Record<string, string>; revenue: number; units: number; orders: number }>();
  for (const r of sales) {
    if (r.month < from || r.month > to) continue;
    if (q.regions?.length && !q.regions.includes(r.region)) continue;
    if (q.channels?.length && !q.channels.includes(r.channel)) continue;
    if (q.productLines?.length && !q.productLines.includes(r.productLine)) continue;
    const key = Object.fromEntries(q.groupBy.map((d) => [d, keyOf(r, d)]));
    const id = q.groupBy.map((d) => key[d]).join("|");
    const g = groups.get(id) ?? { key, revenue: 0, units: 0, orders: 0 };
    g.revenue += r.revenue;
    g.units += r.units;
    g.orders += r.orders;
    groups.set(id, g);
  }
  const value = (g: { revenue: number; units: number; orders: number }) =>
    q.measure === "average_order_value" ? Math.round((g.revenue / g.orders) * 100) / 100 : g[q.measure];
  return new Map([...groups].map(([id, g]) => [id, { key: g.key, value: value(g) }]));
}

/** Runs a query. Time groupings in comparisons are matched by position, e.g. Oct 2026 against Oct 2025. */
export function runQuery(q: SalesQuery) {
  const current = aggregate(q, q.from, q.to);
  const length = monthsBetween(q.from, q.to).length;
  const shift = q.compare === "previous_period" ? -length : q.compare === "same_period_last_year" ? -12 : 0;
  const previous = shift ? aggregate(q, addMonths(q.from, shift), addMonths(q.to, shift)) : null;
  const timeDims: Dimension[] = q.groupBy.filter((d) => d === "month" || d === "quarter" || d === "year");
  const previousId = (key: Record<string, string>) =>
    q.groupBy
      .map((d) => {
        if (!timeDims.includes(d)) return key[d];
        if (d === "month") return addMonths(key[d], shift);
        if (d === "year") return String(Number(key[d]) + shift / 12);
        const [y, qn] = key[d].split("-Q").map(Number);
        const i = y * 4 + (qn - 1) + shift / 3;
        return `${Math.floor(i / 4)}-Q${(i % 4) + 1}`;
      })
      .join("|");
  return [...current.values()].map(({ key, value }) => {
    const before = previous?.get(previousId(key))?.value;
    return {
      ...key,
      value,
      ...(previous && {
        previous: before ?? null,
        changePct: before ? Math.round(((value - before) / before) * 1000) / 10 : null,
      }),
    };
  });
}
