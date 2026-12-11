import { describe, expect, it } from "vitest";
import { emptyData, summarize } from "./model";
import {
  accumulate, addDays, buildMonthComparison, buildTrendSeries, trendCompareMonths, visibleLabels, combineCells, kstToday, niceScale, shortAmount, trendAppChoices,
  trendPeriods, weekStart, type TrendOptions,
} from "./trendSeries";
import type { RevenueData, RevenueRow } from "./types";

const apple = (date: string, gross: number, extra: Partial<RevenueRow> = {}): RevenueRow => ({
  id: `a-${date}-${gross}-${extra.appId ?? "x"}`, reportKey: `apple-sales:${date}`, source: "apple-sales",
  date, period: date.slice(0, 7), appId: "apple:1", appName: "기출", platform: "apple", country: "KR",
  currency: "KRW", proceedsCurrency: "KRW", gross, refunds: 0, fee: null, tax: null, proceeds: Math.round(gross * 0.7),
  units: 1, basis: "estimate", taxClass: "unreviewed", ...extra,
});
const googleSale = (date: string, gross: number, extra: Partial<RevenueRow> = {}): RevenueRow => ({
  id: `g-${date}-${gross}`, reportKey: `google:sales/salesreport_${date.slice(0, 7).replace("-", "")}.csv`, source: "google-sales",
  date, period: date.slice(0, 7), appId: "google:com.app", appName: "기출", platform: "google", country: "KR",
  currency: "KRW", proceedsCurrency: "KRW", gross, refunds: 0, fee: null, tax: null, proceeds: null,
  units: 1, basis: "estimate", taxClass: "unreviewed", ...extra,
});
const googleEarning = (date: string, proceeds: number): RevenueRow => {
  const ym = date.slice(0, 7).replace("-", "");
  return { ...googleSale(date, proceeds), id: `e-${date}-${proceeds}`, source: "google-earnings",
    reportKey: `google:earnings/earnings_${ym}.zip:earnings_${ym}.csv`, basis: "settled", proceeds, fee: 0, tax: 0 };
};
const options = (patch: Partial<TrendOptions> = {}): TrendOptions =>
  ({ unit: "day", range: "30d", metric: "gross", platform: "all", app: "all", ...patch });
const withRows = (rows: RevenueRow[], patch: Partial<RevenueData> = {}): RevenueData => ({ ...emptyData(), rows, ...patch });
const point = (series: ReturnType<typeof buildTrendSeries>, key: string) => series.points.find((item) => item.period.key === key)!;

describe("trend dates", () => {
  it("uses the Korean date regardless of the device time zone", () => {
    expect(kstToday(new Date("2026-12-31T14:59:00Z"))).toBe("2026-12-31");
    expect(kstToday(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
  });
  it("starts weeks on Monday and crosses month and year boundaries", () => {
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(weekStart("2026-12-14")).toBe("2026-12-14");
    expect(weekStart("2027-01-03")).toBe("2026-12-28");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
  });
  it("builds periods that end today", () => {
    const days = trendPeriods("day", "30d", "2026-12-11");
    expect(days).toHaveLength(30);
    expect(days[0].key).toBe("2026-11-12");
    expect(days.at(-1)!.key).toBe("2026-12-11");
    const weeks = trendPeriods("week", "12w", "2026-12-11");
    expect(weeks).toHaveLength(12);
    expect(weeks.at(-1)).toMatchObject({ start: "2026-12-07", end: "2026-12-11" });
    expect(weeks.at(-2)).toMatchObject({ start: "2026-11-30", end: "2026-12-06" });
    const months = trendPeriods("month", "12m", "2027-01-05");
    expect(months.map((item) => item.key)).toEqual([
      "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"]);
    expect(months.at(-1)!.end).toBe("2027-01-05");
    expect(months.find((item) => item.key === "2026-02")!.end).toBe("2026-02-28");
    expect(trendPeriods("month", "all", "2026-03-10", "2026-01").map((item) => item.key)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(trendPeriods("year", "all", "2027-01-05", "2026-01").map((item) => item.key)).toEqual(["2026", "2027"]);
  });
});

describe("cells", () => {
  it("never treats missing reports as zero", () => {
    const known = { state: "known" as const, value: 100, settled: 0, estimate: 100 };
    const none = { state: "none" as const, value: 0, settled: 0, estimate: 0 };
    expect(combineCells([known, none])).toMatchObject({ state: "partial", value: 100 });
    expect(combineCells([none, none])).toMatchObject({ state: "none" });
    expect(combineCells([known, known])).toMatchObject({ state: "known", value: 200 });
    expect(combineCells([undefined])).toBeUndefined();
  });
});

describe("buildTrendSeries", () => {
  it("separates collected zero days from days without reports", () => {
    const data = withRows([apple("2026-12-09", 4900), apple("2026-12-09", 9800)],
      { imports: [{ key: "apple-sales:2026-12-10", name: "empty", importedAt: "", rows: 0 }] });
    const series = buildTrendSeries(data, options({ platform: "apple" }), "2026-12-11");
    expect(point(series, "2026-12-09").total).toMatchObject({ state: "known", value: 14700 });
    expect(point(series, "2026-12-10").total).toMatchObject({ state: "known", value: 0 });
    expect(point(series, "2026-12-11").total).toMatchObject({ state: "none" });
    expect(series.stores).toEqual(["apple"]);
  });
  it("marks a day partial when one store has no report", () => {
    const data = withRows([apple("2026-12-09", 4900), googleSale("2026-11-20", 1000)]);
    const total = point(buildTrendSeries(data, options(), "2026-12-11"), "2026-12-09").total;
    expect(total).toMatchObject({ state: "partial", value: 4900 });
  });
  it("treats a Google day before the latest report date as zero sales", () => {
    const data = withRows([googleSale("2026-12-08", 3000), googleSale("2026-12-10", 2000)]);
    const series = buildTrendSeries(data, options({ platform: "google" }), "2026-12-11");
    expect(point(series, "2026-12-09").total).toMatchObject({ state: "known", value: 0 });
    expect(point(series, "2026-12-11").total).toMatchObject({ state: "none" });
  });
  it("adds weeks from Monday to Sunday", () => {
    const rows = ["2026-11-30", "2026-12-01", "2026-12-06", "2026-12-07"].map((date) => apple(date, 1000));
    const imports = Array.from({ length: 14 }, (_, index) => addDays("2026-11-30", index))
      .map((date) => ({ key: `apple-sales:${date}`, name: date, importedAt: "", rows: 1 }));
    const series = buildTrendSeries(withRows(rows, { imports }), options({ unit: "week", range: "12w", platform: "apple" }), "2026-12-13");
    expect(point(series, "2026-11-30").total).toMatchObject({ state: "known", value: 3000 });
    expect(point(series, "2026-12-07").total).toMatchObject({ state: "known", value: 1000 });
  });
  it("assigns months by calendar date and reuses the stored exchange rates", () => {
    const rows = [
      apple("2026-08-31", 10, { currency: "USD", proceedsCurrency: "USD", proceeds: 7 }),
      apple("2026-09-01", 10, { currency: "USD", proceedsCurrency: "USD", proceeds: 7 }),
    ];
    const data = withRows(rows, {
      rates: { "2026-08:USD": { value: 1300, note: "" }, "2026-09:USD": { value: 1400, note: "" } },
      imports: [...Array.from({ length: 31 }, (_, i) => `2026-08-${String(i + 1).padStart(2, "0")}`),
        ...Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`)]
        .map((date) => ({ key: `apple-sales:${date}`, name: date, importedAt: "", rows: 1 })),
    });
    const series = buildTrendSeries(data, options({ unit: "month", range: "all", platform: "apple" }), "2026-10-02");
    expect(point(series, "2026-08").total).toMatchObject({ state: "known", value: summarize([rows[0]], data).gross });
    expect(point(series, "2026-08").total!.value).toBe(13000);
    expect(point(series, "2026-09").total!.value).toBe(14000);
    expect(point(series, "2026-10").total).toMatchObject({ state: "none" });
  });
  it("keeps sales with a missing exchange rate out of the total", () => {
    const data = withRows([apple("2026-12-09", 1000), apple("2026-12-09", 5, { currency: "USD" })]);
    expect(point(buildTrendSeries(data, options({ platform: "apple" }), "2026-12-11"), "2026-12-09").total)
      .toMatchObject({ state: "partial", value: 1000 });
  });
  it("separates confirmed and estimated income", () => {
    const data = withRows([apple("2026-12-09", 1000), googleSale("2026-12-09", 2000), googleEarning("2026-12-09", 1400)]);
    const day = point(buildTrendSeries(data, options({ metric: "income" }), "2026-12-11"), "2026-12-09");
    expect(day.stores.apple).toMatchObject({ state: "known", value: 700, settled: 0, estimate: 700 });
    expect(day.stores.google).toMatchObject({ state: "known", value: 1400, settled: 1400, estimate: 0 });
    expect(day.total).toMatchObject({ value: 2100, settled: 1400, estimate: 700 });
  });
  it("subtracts refunds for net sales", () => {
    const data = withRows([apple("2026-12-09", 5000), apple("2026-12-09", 0, { refunds: 2000, units: -1 })]);
    expect(point(buildTrendSeries(data, options({ metric: "net", platform: "apple" }), "2026-12-11"), "2026-12-09").total!.value).toBe(3000);
  });
  it("filters one app and proves its zero from the store report", () => {
    const other = { appId: "apple:2", appName: "다른 앱" };
    const data = withRows([apple("2026-12-09", 1000), apple("2026-12-10", 3000, other), apple("2026-12-09", 500, other)]);
    const key = trendAppChoices(data).find((choice) => choice.name === "다른 앱")!.key;
    const series = buildTrendSeries(data, options({ app: key }), "2026-12-11");
    expect(point(series, "2026-12-09").total).toMatchObject({ state: "known", value: 500 });
    expect(point(series, "2026-12-10").total).toMatchObject({ state: "known", value: 3000 });
    expect(series.stores).toEqual(["apple"]);
  });
  it("sums years from months", () => {
    const data = withRows([googleEarning("2026-11-03", 5000), googleEarning("2026-12-03", 6000)]);
    const series = buildTrendSeries(data, options({ unit: "year", range: "all", metric: "income" }), "2026-12-11");
    expect(series.points).toHaveLength(1);
    expect(series.points[0].total).toMatchObject({ state: "known", value: 11000, settled: 11000 });
  });
  it("counts Apple free first downloads", () => {
    const data = withRows([apple("2026-12-09", 0, { productType: "1F", units: 12, proceeds: 0 })]);
    const series = buildTrendSeries(data, options({ metric: "downloads" }), "2026-12-11");
    expect(point(series, "2026-12-09").total).toMatchObject({ state: "known", value: 12 });
    expect(series.stores).toEqual(["apple"]);
  });
  it("reports an empty series without data", () => {
    expect(buildTrendSeries(emptyData(), options(), "2026-12-11").empty).toBe(true);
  });
});

describe("axis", () => {
  it("rounds to readable steps that include zero", () => {
    expect(niceScale(0, 14700)).toEqual({ min: 0, max: 15000, ticks: [0, 5000, 10000, 15000] });
    expect(niceScale(-2000, 9000).ticks).toContain(0);
    expect(niceScale(0, 0)).toEqual({ min: 0, max: 1, ticks: [0, 1] });
  });
  it("abbreviates won amounts", () => {
    expect(shortAmount(9500)).toBe("9,500");
    expect(shortAmount(12000)).toBe("1.2만");
    expect(shortAmount(350000)).toBe("35만");
    expect(shortAmount(12_340_000)).toBe("1234만");
    expect(shortAmount(120_000_000)).toBe("1.2억");
    expect(shortAmount(-25000)).toBe("−2.5만");
  });
});

describe("month comparison", () => {
  const allImports = (month: string, days: number) => Array.from({ length: days }, (_, index) =>
    ({ key: `apple-sales:${month}-${String(index + 1).padStart(2, "0")}`, name: "", importedAt: "", rows: 1 }));
  it("accumulates without treating a missing day as zero", () => {
    const known = (value: number) => ({ state: "known" as const, value, settled: 0, estimate: value });
    const none = { state: "none" as const, value: 0, settled: 0, estimate: 0 };
    expect(accumulate([known(1), known(2), none, known(4)], true)).toEqual([
      { value: 1, state: "known" }, { value: 3, state: "known" }, null, { value: 7, state: "partial" }]);
    expect(accumulate([known(1), undefined, known(4)], false)).toEqual([{ value: 1, state: "known" }, null, { value: 4, state: "known" }]);
  });
  it("keeps each month's own length, stops the current month at today, and labels years only when needed", () => {
    const rows = [apple("2026-02-28", 1000), apple("2026-03-31", 2000), apple("2026-12-05", 500)];
    const data = withRows(rows, { imports: [...allImports("2026-02", 28), ...allImports("2026-03", 31), ...allImports("2026-12", 11)] });
    const result = buildMonthComparison(data, { metric: "gross", platform: "apple", app: "all" }, ["2026-03", "2026-02", "2026-12"], "2026-12-11", true);
    expect(result.lines.map((line) => [line.month, line.days.length, line.label])).toEqual([
      ["2026-02", 28, "2월"], ["2026-03", 31, "3월"], ["2026-12", 11, "12월"]]);
    expect(result.maxDays).toBe(31);
    expect(result.inProgressDay).toBe(11);
    expect(result.lines[0].values.at(-1)).toEqual({ value: 1000, state: "known" });
    expect(result.lines[1].total).toMatchObject({ state: "known", value: 2000 });
    expect(result.lines[1].sameDays).toMatchObject({ state: "known", value: 0 });
    expect(result.lines[2].values[4]).toEqual({ value: 500, state: "known" });
    const crossYear = buildMonthComparison(withRows([apple("2027-01-02", 100), apple("2026-12-02", 100)]),
      { metric: "gross", platform: "apple", app: "all" }, ["2026-12", "2027-01"], "2027-01-05", false);
    expect(crossYear.lines.map((line) => line.label)).toEqual(["26년 12월", "27년 1월"]);
  });
  it("breaks the line on a day without a report", () => {
    const data = withRows([apple("2026-11-01", 100), apple("2026-11-03", 300)],
      { imports: allImports("2026-11", 30).filter((entry) => entry.key !== "apple-sales:2026-11-02") });
    const [line] = buildMonthComparison(data, { metric: "gross", platform: "apple", app: "all" }, ["2026-11"], "2026-12-11", true).lines;
    expect(line.values.slice(0, 4)).toEqual([{ value: 100, state: "known" }, null, { value: 400, state: "partial" }, { value: 400, state: "partial" }]);
    expect(line.total).toMatchObject({ state: "partial", value: 400 });
  });
  it("lists months that have reports", () => {
    const data = withRows([apple("2026-09-01", 1), apple("2026-11-01", 1)]);
    expect(trendCompareMonths(data, { metric: "gross", platform: "all", app: "all" }, "2026-12-11")).toEqual(["2026-09", "2026-11"]);
  });
});

describe("axis labels", () => {
  it("shows every label for twelve slots or fewer", () => {
    expect(visibleLabels(12, 3).every(Boolean)).toBe(true);
    expect(visibleLabels(24, 3, 24).every(Boolean)).toBe(true);
  });
  it("always shows the first, last and selected slot when skipping", () => {
    const shown = visibleLabels(90, 47);
    expect(shown[0] && shown[89] && shown[47]).toBe(true);
    expect(shown.filter(Boolean).length).toBeLessThan(15);
    expect(shown[46] || shown[48]).toBe(false);
  });
  it("gives months a short form for narrow screens", () => {
    const months = trendPeriods("month", "12m", "2026-12-11");
    expect(months.map((month) => month.tiny)).toEqual(["26.1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"]);
    expect(months.every((month) => month.short)).toBe(true);
  });
});
