// Made-up funds from a made-up fund manager, Larkspur Investments. Figures are
// invented for the example and describe no real product.

export interface Fund {
  code: string;
  name: string;
  objective: string;
  assetClass: "Equity" | "Bonds" | "Mixed" | "Money market";
  /** Summary risk indicator, 1 (lower risk) to 7 (higher risk). */
  riskIndicator: number;
  /** Ongoing charges figure, % a year. */
  ongoingChargePct: number;
  entryChargePct: number;
  minimumInvestmentGbp: number;
  launched: number;
  benchmark: string;
  /** Total return % for each calendar year, after charges. */
  annualReturns: Record<number, number>;
  topHoldings: { name: string; weightPct: number }[];
  allocation: Record<string, number>;
}

export const RETURN_YEARS = [2021, 2022, 2023, 2024, 2025];

export const funds: Fund[] = [
  {
    code: "LGE",
    name: "Larkspur Global Equity Fund",
    objective: "Long-term growth from shares in companies around the world.",
    assetClass: "Equity",
    riskIndicator: 5,
    ongoingChargePct: 0.85,
    entryChargePct: 0,
    minimumInvestmentGbp: 1000,
    launched: 2012,
    benchmark: "MSCI World index (GBP)",
    annualReturns: { 2021: 18.2, 2022: -12.4, 2023: 14.1, 2024: 9.8, 2025: 7.3 },
    topHoldings: [
      { name: "Northstar Semiconductors", weightPct: 4.1 },
      { name: "Vale Street Bank", weightPct: 3.2 },
      { name: "Okafor Health", weightPct: 2.9 },
    ],
    allocation: { "North America": 61, Europe: 18, "Asia Pacific": 15, "Emerging markets": 6 },
  },
  {
    code: "LUB",
    name: "Larkspur UK Bond Fund",
    objective: "Income, with some growth, from UK government and company bonds.",
    assetClass: "Bonds",
    riskIndicator: 3,
    ongoingChargePct: 0.45,
    entryChargePct: 0,
    minimumInvestmentGbp: 500,
    launched: 2009,
    benchmark: "iBoxx Sterling Overall index",
    annualReturns: { 2021: -1.2, 2022: -9.8, 2023: 4.6, 2024: 3.1, 2025: 4.0 },
    topHoldings: [
      { name: "UK Treasury 4.25% 2032", weightPct: 8.5 },
      { name: "UK Treasury 1.5% 2026", weightPct: 6.2 },
      { name: "Thameside Water 5% 2030", weightPct: 2.4 },
    ],
    allocation: { "UK government bonds": 58, "UK company bonds": 37, Cash: 5 },
  },
  {
    code: "LSI",
    name: "Larkspur Sustainable Income Fund",
    objective:
      "A regular income and some growth from a mix of shares and bonds chosen against sustainability criteria.",
    assetClass: "Mixed",
    riskIndicator: 4,
    ongoingChargePct: 0.7,
    entryChargePct: 0,
    minimumInvestmentGbp: 1000,
    launched: 2018,
    benchmark: "IA Mixed Investment 40-85% Shares sector",
    annualReturns: { 2021: 10.1, 2022: -6.3, 2023: 7.8, 2024: 5.2, 2025: 6.1 },
    topHoldings: [
      { name: "Greenfield Renewables", weightPct: 3.6 },
      { name: "UK Treasury Green Gilt 0.875% 2033", weightPct: 3.4 },
      { name: "Okafor Health", weightPct: 2.7 },
    ],
    allocation: { Shares: 60, Bonds: 35, Cash: 5 },
  },
  {
    code: "LMM",
    name: "Larkspur Money Market Fund",
    objective: "To keep the value of the investment steady and pay interest in line with short-term rates.",
    assetClass: "Money market",
    riskIndicator: 1,
    ongoingChargePct: 0.15,
    entryChargePct: 0,
    minimumInvestmentGbp: 100,
    launched: 2015,
    benchmark: "SONIA (the sterling overnight interest rate)",
    annualReturns: { 2021: 0.1, 2022: 1.4, 2023: 4.8, 2024: 5.0, 2025: 4.4 },
    topHoldings: [
      { name: "UK Treasury bills", weightPct: 42 },
      { name: "Bank deposits", weightPct: 33 },
      { name: "Certificates of deposit", weightPct: 25 },
    ],
    allocation: { "Treasury bills": 42, Deposits: 33, "Certificates of deposit": 25 },
  },
];

export const findFund = (codeOrName: string) => {
  const q = codeOrName.trim().toLowerCase();
  return funds.find((f) => f.code.toLowerCase() === q) ?? funds.find((f) => f.name.toLowerCase().includes(q));
};

/** Growth of £1 over the given years, compounding each year's return. */
export function cumulativeReturnPct(fund: Fund, from: number, to: number): number | null {
  let growth = 1;
  for (let y = from; y <= to; y++) {
    const r = fund.annualReturns[y];
    if (r == null) return null;
    growth *= 1 + r / 100;
  }
  return Math.round((growth - 1) * 1000) / 10;
}

/**
 * An illustration of what charges cost: the same amount growing at an assumed
 * yearly return before charges, with and without the fund's ongoing charge.
 * Rounded to whole pounds.
 */
export function feeImpact(fund: Fund, amountGbp: number, years: number, assumedReturnPct: number) {
  const gross = 1 + assumedReturnPct / 100;
  const afterCharges = gross * (1 - fund.ongoingChargePct / 100);
  const start = amountGbp * (1 - fund.entryChargePct / 100);
  const withoutCharges = Math.round(amountGbp * gross ** years);
  const withCharges = Math.round(start * afterCharges ** years);
  return { withoutCharges, withCharges, chargesCost: withoutCharges - withCharges };
}
