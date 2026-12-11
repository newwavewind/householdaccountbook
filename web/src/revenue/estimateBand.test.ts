import { describe, expect, it } from "vitest";
import { estimateBands } from "./estimateBand";
import { amounts, emptyData, rateFor } from "./model";
import { parseReport } from "./imports";
import { clearResolvedFxLogs, unresolvedRateKeys } from "./staleFx";
import type { RevenueData, RevenueRow } from "./types";

function appleRow(basis: "estimate" | "settled", period: string, proceeds: number): RevenueRow {
  const estimate = basis === "estimate";
  return {
    id: `${basis}-${period}`,
    reportKey: estimate ? `apple-sales-month:${period}` : `apple-finance:${period}`,
    source: estimate ? "apple-sales" : "apple-finance",
    date: `${period}-01`, endDate: `${period}-28`, period,
    appId: "apple:1", appName: "봄기출", platform: "apple", country: "KR",
    currency: "KRW", proceedsCurrency: "KRW",
    gross: proceeds * 2, refunds: 0, fee: null, tax: null, proceeds, units: 1,
    basis, taxClass: "unreviewed",
  } as RevenueRow;
}
function withRows(rows: RevenueRow[], rates: RevenueData["rates"] = {}): RevenueData {
  return { ...emptyData(), rows, rates };
}

describe("estimate ranges", () => {
  it("bounds an estimate-only month by how past estimates landed", () => {
    // Past months: final is 1.1x and 0.8x the estimate.
    const rows = [
      appleRow("estimate", "2026-07", 100), appleRow("settled", "2026-07", 110),
      appleRow("estimate", "2026-08", 100), appleRow("settled", "2026-08", 80),
      appleRow("estimate", "2026-11", 200),
    ];
    const { bands, gaps } = estimateBands(withRows(rows));
    expect(gaps).toEqual([]);
    expect(bands).toHaveLength(1);
    expect(bands[0]).toMatchObject({ platform: "apple", month: "2026-11", estimate: 200, samples: 2 });
    expect(bands[0].low).toBeCloseTo(160);
    expect(bands[0].high).toBeCloseTo(220);
  });

  it("reports a gap instead of a range when there are too few comparable months", () => {
    const rows = [
      appleRow("estimate", "2026-07", 100), appleRow("settled", "2026-07", 110),
      appleRow("estimate", "2026-11", 200),
    ];
    const { bands, gaps } = estimateBands(withRows(rows));
    expect(bands).toEqual([]);
    expect(gaps).toEqual([{ platform: "apple", month: "2026-11", estimate: 200, samples: 1 }]);
  });

  it("never bands a settled month", () => {
    const rows = [
      appleRow("estimate", "2026-07", 100), appleRow("settled", "2026-07", 110),
      appleRow("estimate", "2026-08", 100), appleRow("settled", "2026-08", 80),
    ];
    const { bands, gaps } = estimateBands(withRows(rows));
    expect(bands).toEqual([]);
    expect(gaps).toEqual([]);
  });
});

describe("store-applied exchange rate", () => {
  const usdEstimate = {
    ...appleRow("estimate", "2026-07", 0),
    id: "usd-est", reportKey: "google:sales/salesreport_202607.zip:salesreport_202607.csv",
    source: "google-sales", platform: "google", appId: "google:com.x", currency: "USD", proceedsCurrency: "USD",
    gross: 10, proceeds: null, units: 1,
  } as unknown as RevenueRow;
  const earningsLine = {
    ...appleRow("settled", "2026-07", 0),
    id: "earn", reportKey: "google:earnings/earnings_202607.zip:PlayApps_202607.csv",
    source: "google-earnings", platform: "google", currency: "KRW", proceedsCurrency: "KRW",
    gross: 14645, proceeds: 14645, storeRate: { currency: "USD", rate: 1464.5 },
  } as unknown as RevenueRow;

  it("prefers the store's rate over the month-end reference", () => {
    const data = withRows([usdEstimate, earningsLine], { "2026-07:USD": { value: 1000, source: "ecb", observedAt: "2026-07-31", asOf: "2026-07-31", note: "" } });
    expect(rateFor(data, "USD", "2026-07")).toBe(1464.5);
    expect(amounts(usdEstimate, data)?.gross).toBeCloseTo(14645);
  });

  it("keeps the month-end reference when the store gave no rate", () => {
    const data = withRows([usdEstimate], { "2026-07:USD": { value: 1000, source: "ecb", observedAt: "2026-07-31", asOf: "2026-07-31", note: "" } });
    expect(rateFor(data, "USD", "2026-07")).toBe(1000);
  });

  it("reads Google's conversion rate from an earnings line", async () => {
    const header = "Description,Transaction Date,Transaction Type,Package ID,Product Title,Merchant Currency,Amount (Merchant Currency),Buyer Currency,Amount (Buyer Currency),Currency Conversion Rate,Refund Type\n";
    const line = 'GPA.3345-1399-3694-37534,"Jul 24, 2026",Charge,com.sanghyun.civillaw,봄기출,KRW,6927,USD,4.73,1464.500000,\n';
    const [row] = await parseReport({ key: "google:earnings/earnings_202607.zip:PlayApps_202607.csv", name: "PlayApps_202607.csv", text: header + line, period: "2026-07" });
    expect(row.storeRate).toEqual({ currency: "USD", rate: 1464.5 });
  });
});

describe("stale FX warnings", () => {
  const warning = {
    id: "log-1", at: "2026-11-27T04:00:00.000Z", status: "partial" as const,
    message: "Apple 33 · Google 11 · 확인 3 · 환율 3건 확인 필요",
    detail: { errors: ["2026-09 COP: ECB 기준환율 지원 통화가 아닙니다.", "Apple 확인 필요 행 3건"] },
  };

  it("drops the warning once no needed rate is missing", () => {
    const data = { ...emptyData(), logs: [warning] };
    const cleared = clearResolvedFxLogs(data);
    expect(cleared.logs[0].message).toBe("Apple 33 · Google 11 · 확인 3");
    expect(cleared.logs[0].detail?.errors).toEqual(["Apple 확인 필요 행 3건"]);
  });

  it("keeps the warning while a needed rate is still missing", () => {
    const usd = {
      ...emptyData(),
      rows: [{ id: "x", reportKey: "google:sales/x.zip:x.csv", source: "google-sales", date: "2026-07-24", period: "2026-07", appId: "google:a", appName: "a", platform: "google", country: "US", currency: "USD", proceedsCurrency: "USD", gross: 5, refunds: 0, fee: null, tax: null, proceeds: null, units: 1, basis: "estimate", taxClass: "unreviewed" }] as RevenueRow[],
      logs: [warning],
    };
    expect(unresolvedRateKeys(usd)).toEqual(["2026-07:USD"]);
    expect(clearResolvedFxLogs(usd)).toBe(usd);
  });
});
