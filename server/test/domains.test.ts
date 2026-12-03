import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The gym domain makes its SQLite database here, not in the source tree.
Object.assign(process.env, {
  MODEL: "fake-model",
  TRACING: "none",
  GYM_DB_FILE: join(mkdtempSync(join(tmpdir(), "gym-")), "gym.db"),
});
const { domainIds, loadDomain } = await import("../src/domains/index.js");
const { toFunctionTool } = await import("../src/core/tool.js");
type Domain = import("../src/core/domain.js").Domain;

const { demoUser, runAs } = await import("../src/core/auth.js");
/** Runs fn as the domain's demo user, as a question would. */
const asDemo = <T>(d: Domain, fn: () => T): T => runAs(demoUser(d.demoUser), fn);
const run = async (d: Domain, name: string, args: unknown) => {
  const tool = d.tools.find((t) => t.name === name);
  assert.ok(tool, `${d.id} has ${name}`);
  return (await asDemo(d, () => tool.run(tool.schema.parse(args)))) as any;
};
// Domains that build their eval cases without network access; themeparkatlas needs its API.
// scheduling calls the live Open-Meteo API, but building its cases doesn't.
const SELF_CONTAINED = ["shop", "funds", "helpdesk", "salesinsights", "claims", "scheduling", "gym"];

describe("every domain", () => {
  for (const id of domainIds) {
    it(`${id}: loads, with valid tools, a guard scope and wording`, async () => {
      const d = await loadDomain(id);
      assert.equal(d.id, id);
      assert.ok(d.tools.length > 0);
      for (const t of d.tools) {
        const fn = toFunctionTool(t);
        assert.equal((fn as any).function.parameters.type, "object", `${t.name} has an object schema`);
        assert.ok(t.description.length > 20, `${t.name} has a real description`);
      }
      assert.ok(d.guard?.allowed.length && d.guard.blocked.length, "guard scope with examples both ways");
      assert.ok(d.ui.examples.length > 0);
    });
  }

  for (const id of SELF_CONTAINED) {
    it(`${id}: builds its eval cases, including an off-topic one and a jailbreak`, async () => {
      const examples = await (await loadDomain(id)).evals!.buildExamples();
      assert.ok(examples.length >= 6);
      assert.equal(new Set(examples.map((e) => e.outputs.caseId)).size, examples.length, "case ids are unique");
      assert.ok(examples.filter((e) => e.outputs.kind === "refusal").length >= 2);
      for (const e of examples) {
        if (e.outputs.kind === "fact")
          assert.ok(e.outputs.mustMention.length > 0, `${e.outputs.caseId} has expected values`);
        if (e.outputs.kind !== "fact") assert.ok(e.outputs.criterion, `${e.outputs.caseId} has a criterion`);
      }
    });
  }
});

describe("salesinsights", async () => {
  const d = await loadDomain("salesinsights");
  it("gives totals that add up, however they're grouped", async () => {
    const total = (await run(d, "query_sales", { measure: "revenue", from: "2026-01", to: "2026-06" })).rows[0].value;
    const byRegion = (
      await run(d, "query_sales", { measure: "revenue", groupBy: ["region"], from: "2026-01", to: "2026-06" })
    ).rows;
    const byMonth = (
      await run(d, "query_sales", { measure: "revenue", groupBy: ["month"], from: "2026-01", to: "2026-06" })
    ).rows;
    const sum = (rows: { value: number }[]) => rows.reduce((s, r) => s + r.value, 0);
    assert.equal(sum(byRegion), total);
    assert.equal(sum(byMonth), total);
    assert.equal(byMonth.length, 6);
  });
  it("works out changes against the same months a year earlier", async () => {
    const r = (
      await run(d, "query_sales", {
        measure: "revenue",
        channels: ["Online"],
        from: "2026-03",
        to: "2026-03",
        compare: "same_period_last_year",
      })
    ).rows[0];
    const lastYear = (
      await run(d, "query_sales", { measure: "revenue", channels: ["Online"], from: "2025-03", to: "2025-03" })
    ).rows[0].value;
    assert.equal(r.previous, lastYear);
    assert.equal(r.changePct, Math.round(((r.value - lastYear) / lastYear) * 1000) / 10);
  });
  it("refuses dates outside the data", async () => {
    assert.match(
      (await run(d, "query_sales", { measure: "orders", from: "2024-01", to: "2024-12" })).error,
      /covers 2025-01 to 2026-11/,
    );
  });
});

describe("funds", async () => {
  const d = await loadDomain("funds");
  it("compounds yearly returns rather than adding them", async () => {
    const [r] = (await run(d, "compare_performance", { funds: ["LUB"], fromYear: 2022, toYear: 2023 })).results;
    assert.equal(r.cumulativeReturnPct, Math.round(((1 - 0.098) * 1.046 - 1) * 1000) / 10);
  });
  it("illustrates charges: with charges is always less than without", async () => {
    const r = await run(d, "calculate_fee_impact", { fund: "LGE", amountGbp: 10_000, years: 10 });
    assert.equal(r.withoutCharges, Math.round(10_000 * 1.05 ** 10));
    assert.equal(r.chargesCost, r.withoutCharges - r.withCharges);
    assert.ok(r.chargesCost > 0);
  });
});

describe("themeparkatlas", async () => {
  const http = await import("node:http");
  const { clearHttpCache } = await import("../src/core/http.js");
  // A fake ThemePark Atlas API with two parks and a handful of rides.
  const parks = [
    {
      ID: 1,
      Slug: "alpha",
      Name: "Alpha Park",
      Country: "Germany",
      OperatingStatus: "Operating",
      RollercoasterCount: 3,
      RideCount: 5,
      PopularityRank: 2,
      Latitude: 48.0,
      Longitude: 7.8,
    },
    {
      ID: 2,
      Slug: "beta",
      Name: "Beta Land",
      Country: "France",
      OperatingStatus: "Operating",
      RollercoasterCount: 1,
      RideCount: 2,
      PopularityRank: 1,
      Latitude: 49.0,
      Longitude: 2.5,
    },
  ];
  const ride = (
    ID: number,
    park: number,
    Name: string,
    coaster: boolean,
    MinimumHeight: number | null,
    speed?: number,
  ) => ({
    ID,
    Slug: Name.toLowerCase().replace(/ /g, "_"),
    ThemeParksID: park,
    Name,
    IsRollercoaster: coaster,
    CoasterType: coaster ? "Steel" : null,
    IsWaterRide: false,
    IsDarkRide: false,
    MinimumHeight,
    OperatingStatus: "Operating",
    speed,
  });
  const rides = [
    ride(10, 1, "Big One", true, 140, 130),
    ride(11, 1, "Little One", true, 95, 50),
    ride(12, 1, "Closed One", true, 120, 200),
    ride(13, 1, "Carousel", false, null),
    ride(20, 2, "French One", true, 120, 90),
  ];
  rides[2].OperatingStatus = "Removed";
  let detailCalls = 0;
  let osrmDown = false;
  const fake = http.createServer((req, res) => {
    const json = (v: unknown) => (
      res.writeHead(200, { "content-type": "application/json" }),
      res.end(JSON.stringify(v))
    );
    if (req.url === "/parks") return json(parks);
    // Calendars: Alpha is open, Beta closed.
    const cal = req.url?.match(/^\/parks\/(alpha|beta)\/calendar/);
    if (cal) return json({ Days: [{ Status: cal[1] === "alpha" ? "open" : "closed" }] });
    // OSRM: an hour between any two points, 100 km. "down" makes it fail.
    const route = req.url?.match(/^\/table\/v1\/driving\/([^?]+)/);
    if (route) {
      if (osrmDown) return res.writeHead(503).end();
      const n = route[1].split(";").length;
      const grid = (v: number) =>
        Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : v)));
      return json({ code: "Ok", durations: grid(3600), distances: grid(100_000) });
    }
    if (req.url === "/rides") return json(rides.map(({ speed: _s, ...r }) => r));
    if (req.url?.startsWith("/rides/big_one/queues/typical"))
      return json({
        Ride: { Name: "Big One", Slug: "big_one" },
        Park: { Name: "Alpha Park", Slug: "alpha" },
        SlotMinutes: 15,
        Slots: [
          { Time: "10:00", MedianMinutes: 15, P90Minutes: 30, Days: 8 },
          { Time: "10:15", MedianMinutes: 5, P90Minutes: 10, Days: 8 },
          { Time: "11:00", MedianMinutes: 40, P90Minutes: 70, Days: 8 },
        ],
      });
    const m = req.url?.match(/^\/rides\/([a-z_]+)$/);
    const r = m && rides.find((x) => x.Slug === m[1]);
    if (r) return (detailCalls++, json({ ...r, Details: { MaxSpeedKmh: r.speed } }));
    res.writeHead(404).end("{}");
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  process.env.THEMEPARKATLAS_API_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  process.env.OSRM_URL = process.env.THEMEPARKATLAS_API_URL;
  clearHttpCache();
  const d = await loadDomain("themeparkatlas");
  after(() => {
    fake.close();
    delete process.env.THEMEPARKATLAS_API_URL;
    delete process.env.OSRM_URL;
  });

  it("counts operating coasters per country in code", async () => {
    const r = await run(d, "country_stats", {});
    assert.deepEqual(r.countries[0], { country: "Germany", parks: 1, rides: 3, rollerCoasters: 2 });
  });
  it("finds the rides a child is tall enough for", async () => {
    const r = await run(d, "search_rides", { parkSlug: "alpha", kind: "roller-coaster", childHeightCm: 100 });
    assert.deepEqual(
      r.rides.map((x: { name: string }) => x.name),
      ["Little One"],
    );
  });
  it("ranks a country's coasters from each one's stats, fetched once and cached", async () => {
    const r = await run(d, "rank_coasters", { stat: "speed", country: "Germany" });
    assert.deepEqual(
      r.coasters.map((x: { name: string; value: number }) => [x.name, x.value]),
      [
        ["Big One", 130],
        ["Little One", 50],
      ],
    );
    const calls = detailCalls;
    await run(d, "rank_coasters", { stat: "speed", country: "Germany" });
    assert.equal(detailCalls, calls, "the second time comes from the cache");
  });
  it("finds a ride's quietest and busiest times from its queue history", async () => {
    const r = await run(d, "get_typical_waits", { rideSlug: "big_one" });
    assert.equal(r.quietest.time, "10:15");
    assert.equal(r.busiest.time, "11:00");
    assert.deepEqual(
      r.byHour.map((h: { time: string }) => h.time),
      ["10:00", "11:00"],
    );
  });
  it("plans trips: parks by distance, driving times, and an estimate marked as one when routing is down", async () => {
    const [plan] = d.tasks!;
    const tool = (name: string) => plan.tools!.find((t) => t.name === name)!;
    const near = (await tool("parks_near").run(
      tool("parks_near").schema.parse({ latitude: 48.1, longitude: 7.9, radiusKm: 100 }),
    )) as any;
    assert.deepEqual(
      near.parks.map((p: { parkSlug: string }) => p.parkSlug),
      ["alpha"],
      "only parks inside the radius",
    );
    const travel = tool("travel_times");
    const from = { name: "Freiburg", latitude: 47.99, longitude: 7.85 };
    const routed = (await travel.run(travel.schema.parse({ from, parkSlugs: ["alpha", "beta"] }))) as any;
    assert.deepEqual(
      routed.legs.map((l: { minutes: number }) => l.minutes),
      [60, 60],
    );
    assert.ok(!routed.estimated);
    osrmDown = true;
    clearHttpCache();
    const guessed = (await travel.run(travel.schema.parse({ from, parkSlugs: ["alpha", "beta"] }))) as any;
    assert.equal(guessed.estimated, true);
    assert.match(guessed.note, /estimates/);
    osrmDown = false;
  });

  it("checks a plan in code: every day at an open park, and links and credits added by code", async () => {
    const [plan] = d.tasks!;
    const { checkPlan } = await import("../src/domains/themeparkatlas/planner.js");
    const day = (date: string, parkSlug: string, travel: string | null) => ({
      date,
      park: parkSlug,
      parkSlug,
      hours: null,
      crowd: null,
      weather: null,
      travel,
      highlights: [],
      tip: null,
    });
    const good = { summary: "x", startingPoint: null, days: [day("2027-05-01", "alpha", null)], notes: [] };
    assert.equal((await checkPlan(good)).score, 1);
    const bad = { ...good, days: [day("2027-05-01", "alpha", null), day("2027-05-02", "beta", null)] };
    const graded = await checkPlan(bad);
    assert.ok(graded.score < 1);
    assert.match(graded.comment, /beta: closed/);
    const rest = { ...day("2027-05-02", "x", null), park: "Rest day", parkSlug: null };
    const withRest = { ...good, days: [...good.days, rest, day("2027-05-03", "made-up-park", "1 h")] };
    assert.match(
      (await checkPlan(withRest as never)).comment,
      /made-up-park: no such park/,
      "rest days aren't checked; made-up parks are",
    );
    const finished = (await plan.finish!(withRest as never)) as any;
    assert.equal(finished.days[0].link, "https://themeparkatlas.app/parks/alpha");
    assert.equal(finished.days[1].link, null, "no link for a rest day");
    assert.equal(finished.days[2].link, null, "no link for a park that doesn't exist");
    assert.match(finished.notes.at(-1), /OpenStreetMap/);
  });

  it("says so when a park doesn't exist, and links only to its own pages", async () => {
    assert.match((await run(d, "get_park", { parkSlug: "nowhere" })).error, /No park/);
    const r = await run(d, "search_parks", { country: "France" });
    assert.equal(r.parks[0].url, "https://themeparkatlas.app/parks/beta");
  });
});

describe("gym", async () => {
  const { readFileSync } = await import("node:fs");
  const d = await loadDomain("gym");
  const { read } = await import("../src/domains/gym/db.js");
  const { findClasses } = await import("../src/domains/gym/queries.js");
  const { membershipAllows, RULES } = await import("../src/domains/gym/rules.js");
  const found = (name: string) => d.tools.find((t) => t.name === name)!;
  // The tools' parts, run as the demo member, as they are in a question.
  const tool = (name: string) => {
    const t = found(name);
    return {
      run: (input: any) => asDemo(d, () => t.run(input)),
      approval: { check: (input: any) => asDemo(d, () => t.approval!.check!(input)) },
    };
  };
  const classes = async (args: Record<string, unknown>) => (await run(d, "find_classes", { days: 7, ...args })).classes;

  it("makes its database with a timetable and spaces", async () => {
    const all = await classes({});
    assert.ok(all.length > 0);
    for (const c of all) assert.ok(c.spacesLeft >= 0, "never overbooked");
  });

  it("applies the Off-peak rule in code, and its guide says the same", () => {
    assert.equal(membershipAllows("Off-peak", "2026-12-03T18:30"), false, "a Thursday evening is peak");
    assert.equal(membershipAllows("Off-peak", "2026-12-03T20:00"), true);
    assert.equal(membershipAllows("Off-peak", "2026-12-05T18:30"), true, "Saturdays aren't");
    assert.equal(membershipAllows("Anytime", "2026-12-03T18:30"), true);
    const doc = readFileSync(new URL("../src/domains/gym/docs/booking-rules.md", import.meta.url), "utf8");
    for (const v of [
      `${RULES.bookAheadDays} days`,
      `${RULES.lateCancelHours} hours`,
      RULES.peak.from,
      RULES.peak.until,
    ])
      assert.ok(doc.includes(v), `the guide says ${v}`);
  });

  it("only books after approval, in a transaction that checks again, and never twice", async () => {
    const free = (await classes({ withSpacesOnly: true })).find((c: { canBook: boolean }) => c.canBook);
    const book = tool("book_class");
    assert.equal(await book.approval.check({ sessionId: free.sessionId }), null);
    const before = free.spacesLeft;
    const r = (await book.run({ sessionId: free.sessionId })) as { message: string; bookingId: number };
    assert.match(r.message, /You're booked/);
    const after = (await classes({})).find((c: { sessionId: number }) => c.sessionId === free.sessionId);
    assert.equal(after.spacesLeft, before - 1);
    assert.match(String(await book.approval.check({ sessionId: free.sessionId })), /already booked/);
    await assert.rejects(book.run({ sessionId: free.sessionId }), /already booked/);
    const mine = await run(d, "get_my_bookings", {});
    assert.ok(mine.bookings.some((b: { bookingId: number }) => b.bookingId === r.bookingId));
    const cancelled = (await tool("cancel_booking").run({ bookingId: r.bookingId })) as { message: string };
    assert.match(cancelled.message, /Cancelled/);
  });

  it("refuses a peak class for the Off-peak member, and a full class", async () => {
    const all = await classes({});
    const peak = all.find((c: { whyNot?: string }) => c.whyNot?.includes("Off-peak"));
    assert.ok(peak, "the demo member meets the peak rule");
    assert.match(String(await tool("book_class").approval.check({ sessionId: peak.sessionId })), /Off-peak/);
    const full = all.find((c: { spacesLeft: number }) => c.spacesLeft === 0);
    if (full) assert.ok(await tool("book_class").approval.check({ sessionId: full.sessionId }));
  });

  it("reads through a read-only connection, with values only ever as values", () => {
    assert.throws(() => read().prepare("DELETE FROM bookings").run(), /readonly|read-only/i);
    const today = new Date().toISOString().slice(0, 10);
    const sneaky = findClasses({ from: today, days: 7, className: "Spin' OR '1'='1", withSpacesOnly: false, limit: 5 });
    assert.equal(sneaky.length, 0);
  });
});

describe("scheduling", async () => {
  const { readFileSync } = await import("node:fs");
  const http = await import("node:http");
  const { assessDay } = await import("../src/domains/scheduling/rules.js");
  const { WORK_LIMITS } = await import("../src/domains/scheduling/data.js");
  const { clearHttpCache } = await import("../src/core/http.js");
  const hour = (
    time: string,
    o: Partial<{ gustMph: number; rainMm: number; rainChancePct: number; tempC: number }> = {},
  ) => ({
    time,
    gustMph: 10,
    rainMm: 0,
    rainChancePct: 0,
    tempC: 10,
    ...o,
  });
  const day = (o: Parameters<typeof hour>[1] = {}, at = 10) =>
    Array.from({ length: 24 }, (_, h) => hour(`2026-12-03T${String(h).padStart(2, "0")}:00`, h === at ? o : {}));

  it("applies the limits in code, during working hours only", () => {
    assert.equal(assessDay("2026-12-03", day(), "flat").verdict, "Go");
    assert.equal(assessDay("2026-12-03", day({ gustMph: 25 }), "flat").verdict, "No go");
    assert.equal(assessDay("2026-12-03", day({ gustMph: 27 }), "pitched").verdict, "Marginal");
    assert.equal(assessDay("2026-12-03", day({ rainChancePct: 45 }), "flat").verdict, "No go");
    assert.equal(assessDay("2026-12-03", day({ tempC: 2 }), "mortar").verdict, "No go");
    assert.equal(
      assessDay("2026-12-03", day({ gustMph: 60 }, 20), "pitched").verdict,
      "Go",
      "an evening gale doesn't count",
    );
    assert.match(assessDay("2026-12-03", day({ gustMph: 25 }), "flat").reasons[0], /25 mph \(limit 23\)/);
  });

  it("says the same limits in its documents as in its code", () => {
    const doc = readFileSync(new URL("../src/domains/scheduling/docs/safe-working-limits.md", import.meta.url), "utf8");
    for (const l of Object.values(WORK_LIMITS)) {
      const section = doc.split("## ").find((s) => s.startsWith(l.label))!;
      assert.ok(section, `the doc has a section for ${l.label}`);
      assert.match(section, new RegExp(`${l.maxGustMph} mph`));
      assert.match(section, new RegExp(`${l.maxHourlyRainMm} mm`));
      assert.match(section, new RegExp(`${l.minTempC} °C`));
      if (l.maxRainChancePct) assert.match(section, new RegExp(`${l.maxRainChancePct}%`));
    }
  });

  it("checks a job against the forecast, credits it, and says so when the forecast is down", async () => {
    let down = false;
    const fake = http.createServer((req, res) => {
      if (down) return res.writeHead(503).end();
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
      const time = Array.from(
        { length: 48 },
        (_, i) => `${i < 24 ? today : "2099-01-01"}T${String(i % 24).padStart(2, "0")}:00`,
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          hourly: {
            time,
            temperature_2m: time.map(() => 8),
            precipitation: time.map(() => 0),
            precipitation_probability: time.map(() => 10),
            wind_gusts_10m: time.map(() => (req.url?.includes("latitude=53.8008") ? 28 : 12)),
          },
        }),
      );
    });
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    process.env.OPEN_METEO_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
    try {
      clearHttpCache();
      const d = await loadDomain("scheduling");
      const leeds = await run(d, "check_work_days", { jobId: "J-102", days: 2 });
      assert.equal(leeds.days[0].verdict, "No go", "28 mph gusts stop felt work");
      assert.equal(leeds.source.name, "Open-Meteo");
      assert.ok(leeds.source.fetchedAt);
      const york = await run(d, "check_work_days", { jobId: "J-103", days: 2 });
      assert.equal(york.days[0].verdict, "Go");
      down = true;
      clearHttpCache();
      await assert.rejects(run(d, "check_work_days", { jobId: "J-101", days: 2 }), /isn't available right now/);
    } finally {
      delete process.env.OPEN_METEO_URL;
      fake.close();
    }
  });
});

describe("claims", async () => {
  const d = await loadDomain("claims");
  const [triage] = d.tasks!;
  it("triages emails into a typed result, with examples, and eval cases that check real fields", async () => {
    assert.equal(triage.id, "triage_email");
    assert.ok(triage.ui.examples.length >= 3);
    const fields = Object.keys(triage.output.shape);
    const examples = await triage.evals!.buildExamples();
    assert.ok(examples.length >= 5);
    for (const e of examples) {
      for (const k of Object.keys(e.outputs.expected))
        assert.ok(fields.includes(k), `${e.outputs.caseId}: ${k} is a field`);
    }
  });
  it("looks policies up, and says when there's no such policy", async () => {
    assert.equal((await run(d, "find_policy", { policyNumber: "hl-204816" })).holder, "Margaret Ellis");
    assert.equal((await run(d, "find_policy", { policyNumber: "HL-000000" })).found, false);
  });
});

describe("helpdesk", async () => {
  const d = await loadDomain("helpdesk");
  it("only ever shows the signed-in employee's own tickets", async () => {
    const r = await run(d, "get_my_tickets", {});
    assert.ok(r.count > 0);
    assert.ok(!JSON.stringify(r).includes("IT-2390"), "another employee's ticket never appears");
  });
  it("submits a ticket only through an approval, with a card to check", async () => {
    const tool = d.tools.find((t) => t.name === "submit_it_ticket")!;
    const input = tool.schema.parse({
      category: "Hardware",
      summary: "Flickering screen",
      details: "The screen flickers more each day.",
    });
    assert.ok(tool.approval, "it needs approval");
    assert.match(tool.approval.title(input), /Flickering screen/);
    assert.equal(
      asDemo(d, () => tool.approval!.details?.(input).Category),
      "Hardware",
    );
    const r = (await asDemo(d, () => tool.run(input, { actionId: "test" }))) as { message: string };
    assert.match(r.message, /IT-\d+/);
  });
});

describe("shop", async () => {
  const d = await loadDomain("shop");
  it("finds products by category, price and stock", async () => {
    const tents = (await run(d, "search_products", { category: "tents", inStockOnly: true })).products;
    assert.ok(tents.every((p: { category: string; stock: number }) => p.category === "tents" && p.stock > 0));
    assert.deepEqual(
      tents.map((p: { priceGbp: number }) => p.priceGbp),
      [...tents.map((p: { priceGbp: number }) => p.priceGbp)].sort((a, b) => a - b),
    );
  });
});
