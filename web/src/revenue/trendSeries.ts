import { money, summarize } from "./model";
import { dailyAppIdentity, dailyRevenue, isDailySale, summarizeCalendarMonth } from "./dailyRevenue";
import { dailyDownloads } from "./downloads";
import { reportSource } from "./reportSelection";
import { summarizeRevenueIncome, type IncomePeriodRange } from "./revenueIncome";
import type { Platform, RevenueData, RevenueRow } from "./types";

export type TrendUnit = "day" | "week" | "month" | "year";
export type TrendRange = "30d" | "90d" | "12w" | "26w" | "12m" | "all";
export type TrendMetric = "gross" | "net" | "income" | "downloads";
export type TrendStore = Platform | "all";
export interface TrendOptions {
  unit: TrendUnit;
  range: TrendRange;
  metric: TrendMetric;
  platform: TrendStore;
  /** "all" or an app identity key from {@link trendAppChoices}. */
  app: string;
}
/** short: axis label · tiny: axis label on a narrow screen · long: full name for the detail panel. */
export interface TrendPeriod { key: string; start: string; end: string; short: string; tiny: string; long: string }
/** known: complete · partial: known subtotal only · none: no report · overlap: report periods overlap, not summed. */
export type TrendCellState = "known" | "partial" | "none" | "overlap";
export interface TrendCell { state: TrendCellState; value: number; settled: number; estimate: number }
export interface TrendPoint { period: TrendPeriod; stores: Partial<Record<Platform, TrendCell>>; total?: TrendCell }
export interface TrendSeries { points: TrendPoint[]; stores: Platform[]; hasBasis: boolean; empty: boolean }

export const trendRanges: Record<TrendUnit, { value: TrendRange; label: string }[]> = {
  day: [{ value: "30d", label: "최근 30일" }, { value: "90d", label: "최근 90일" }],
  week: [{ value: "12w", label: "최근 12주" }, { value: "26w", label: "최근 26주" }],
  month: [{ value: "12m", label: "최근 12개월" }, { value: "all", label: "전체" }],
  year: [{ value: "all", label: "전체" }],
};
export const trendMetricLabels: Record<TrendMetric, string> = {
  gross: "판매액 (환불 전)",
  net: "환불 차감 후 판매액",
  income: "보고서 기준 수익",
  downloads: "다운로드·설치",
};
const STORES: Platform[] = ["apple", "google"];
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** Today's calendar date in Korea, independent of the device time zone. */
export function kstToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
export function addDays(date: string, days: number) {
  const value = utc(date);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
/** Monday of the week containing the date (Korean business weeks run Monday to Sunday). */
export function weekStart(date: string) {
  return addDays(date, -((utc(date).getUTCDay() + 6) % 7));
}
export function addMonths(month: string, by: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + by, 1)).toISOString().slice(0, 7);
}
export function monthEnd(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
}
const dayParts = (date: string) => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) });
const longDate = (date: string, withYear = true) => {
  const { year, month, day } = dayParts(date);
  return `${withYear ? `${year}년 ` : ""}${month}월 ${day}일`;
};

/** Report periods ending at `today` (KST). Weeks start on Monday; the current period stops at today. */
export function trendPeriods(unit: TrendUnit, range: TrendRange, today: string, firstMonth?: string): TrendPeriod[] {
  const currentMonth = today.slice(0, 7);
  if (unit === "day") {
    const count = range === "90d" ? 90 : 30;
    return Array.from({ length: count }, (_, index) => {
      const date = addDays(today, index - count + 1);
      const { month, day } = dayParts(date);
      return { key: date, start: date, end: date, short: `${month}.${day}`, tiny: day === 1 ? `${month}.1` : String(day), long: `${longDate(date)} (${WEEKDAYS[utc(date).getUTCDay()]})` };
    });
  }
  if (unit === "week") {
    const count = range === "26w" ? 26 : 12;
    const current = weekStart(today);
    return Array.from({ length: count }, (_, index) => {
      const start = addDays(current, (index - count + 1) * 7);
      const fullEnd = addDays(start, 6);
      const end = fullEnd < today ? fullEnd : today;
      const { month, day } = dayParts(start);
      const sameYear = start.slice(0, 4) === end.slice(0, 4);
      return { key: start, start, end, short: `${month}.${day}~`, tiny: `${month}.${day}`,
        long: `${longDate(start)} ~ ${longDate(end, !sameYear)}${end < fullEnd ? " (오늘까지)" : ""}` };
    });
  }
  if (unit === "month") {
    const first = range === "all" && firstMonth && firstMonth <= currentMonth ? firstMonth : addMonths(currentMonth, -11);
    const months: string[] = [];
    for (let month = first; month <= currentMonth; month = addMonths(month, 1)) months.push(month);
    return months.map((month, index) => {
      const year = Number(month.slice(0, 4)), monthNumber = Number(month.slice(5));
      return { key: month, start: `${month}-01`, end: month === currentMonth ? today : monthEnd(month),
        short: index === 0 || monthNumber === 1 ? `${String(year).slice(2)}년 ${monthNumber}월` : `${monthNumber}월`,
        tiny: index === 0 || monthNumber === 1 ? `${String(year).slice(2)}.${monthNumber}` : String(monthNumber),
        long: `${year}년 ${monthNumber}월${month === currentMonth ? " (오늘까지)" : ""}` };
    });
  }
  const currentYear = Number(today.slice(0, 4));
  const firstYear = Math.min(currentYear, firstMonth ? Number(firstMonth.slice(0, 4)) : currentYear);
  return Array.from({ length: currentYear - firstYear + 1 }, (_, index) => {
    const year = firstYear + index;
    return { key: String(year), start: `${year}-01-01`, end: year === currentYear ? today : `${year}-12-31`,
      short: `${year}년`, tiny: `${String(year).slice(2)}년`, long: `${year}년${year === currentYear ? " (오늘까지)" : ""}` };
  });
}

const NONE: TrendCell = { state: "none", value: 0, settled: 0, estimate: 0 };
const cell = (state: TrendCellState, value: number, settled = 0): TrendCell =>
  state === "none" || state === "overlap" ? { ...NONE, state } : { state, value, settled, estimate: value - settled };

/** Sum stores or days. Missing parts make the result partial; nothing missing is counted as zero. */
export function combineCells(cells: (TrendCell | undefined)[]): TrendCell | undefined {
  const present = cells.filter((item): item is TrendCell => !!item);
  if (!present.length) return undefined;
  const informative = present.filter((item) => item.state === "known" || item.state === "partial");
  if (!informative.length) return { ...NONE, state: present.some((item) => item.state === "overlap") ? "overlap" : "none" };
  return {
    state: present.every((item) => item.state === "known") ? "known" : "partial",
    value: informative.reduce((sum, item) => sum + item.value, 0),
    settled: informative.reduce((sum, item) => sum + item.settled, 0),
    estimate: informative.reduce((sum, item) => sum + item.estimate, 0),
  };
}

const appKeyCache = new WeakMap<RevenueData, Map<string, string>>();
/** App identity used by the daily screens: an app group joins its iOS and Android versions. */
export function trendAppKey(data: RevenueData, row: Pick<RevenueRow, "appId" | "appName" | "platform">) {
  let cache = appKeyCache.get(data);
  if (!cache) appKeyCache.set(data, cache = new Map());
  const id = `${row.platform}|${row.appId}`;
  let key = cache.get(id);
  if (key === undefined) cache.set(id, key = dailyAppIdentity(data, row).key);
  return key;
}
export function trendAppChoices(data: RevenueData) {
  const choices = new Map<string, string>();
  for (const row of data.rows) {
    const key = trendAppKey(data, row);
    if (!choices.has(key)) choices.set(key, dailyAppIdentity(data, row).name);
  }
  return [...choices].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name, "ko"));
}
export function hasTrendDownloads(data: RevenueData) {
  return (data.installReports?.length ?? 0) > 0 || data.rows.some((row) => row.platform === "apple" && !!row.productType);
}

function indexByMonth(rows: RevenueRow[]) {
  const months = new Map<string, Set<RevenueRow>>();
  const add = (month: string, row: RevenueRow) => {
    let bucket = months.get(month);
    if (!bucket) months.set(month, bucket = new Set());
    bucket.add(row);
  };
  for (const row of rows) { add(row.period, row); add(row.date.slice(0, 7), row); }
  return new Map([...months].map(([month, bucket]) => [month, [...bucket]]));
}

interface Context {
  data: RevenueData;
  options: TrendOptions;
  today: string;
  rows: RevenueRow[];
  filtered: boolean;
  byMonth: Map<string, RevenueRow[]>;
  fullByMonth: Map<string, RevenueRow[]>;
  appleDays: Set<string>;
  googleLatest: Map<string, string>;
  firstMonth: Partial<Record<Platform, string>>;
}
const monthRows = (index: Map<string, RevenueRow[]>, ...months: string[]) =>
  [...new Set(months.flatMap((month) => index.get(month) ?? []))];

/** A collected report with no line for the app/day proves zero; a missing report proves nothing. */
function salesCollected(ctx: Context, store: Platform, date: string) {
  return store === "apple" ? ctx.appleDays.has(date) : (ctx.googleLatest.get(date.slice(0, 7)) ?? "") >= date;
}

function dayCell(ctx: Context, store: Platform, date: string): TrendCell {
  const { data, options } = ctx;
  const month = date.slice(0, 7);
  const day = dailyRevenue(data, date, store, ctx.byMonth.get(month) ?? []);
  if (options.metric !== "income") {
    if (!day.sales.length) return salesCollected(ctx, store, date) ? cell("known", 0) : NONE;
    const state = day.completeSales ? "known" : day.sales.length > day.salesTotals.missingGrossFx ? "partial" : "none";
    return cell(state, options.metric === "gross" ? day.salesTotals.gross : day.salesTotals.gross - day.salesTotals.refunds);
  }
  if (day.income.length) {
    const state = day.completeIncome ? "known" : day.hasKnownIncome ? "partial" : "none";
    return cell(state, day.incomeTotals.proceeds, summarize(day.income.filter((row) => row.basis === "settled"), data).proceeds);
  }
  if (store === "google") {
    const full = ctx.filtered ? dailyRevenue(data, date, "google", ctx.fullByMonth.get(month) ?? []) : day;
    // A complete Google earnings report covers the whole month, so an absent date earned nothing.
    if (full.googleFinal) return full.googleIncomeIncomplete ? NONE : cell("known", 0, 0);
  }
  return salesCollected(ctx, store, date) ? cell("known", 0) : NONE;
}

function downloadDayCell(ctx: Context, store: Platform, date: string): TrendCell {
  const { data, options } = ctx;
  const rows = ctx.fullByMonth.get(date.slice(0, 7)) ?? [];
  const downloads = dailyDownloads(data, date, store, rows);
  const known = store === "apple" ? downloads.appleKnown : downloads.googleKnown;
  if (!known) {
    // An imported, empty Apple daily report means no downloads that day.
    const appleEmpty = store === "apple" && ctx.appleDays.has(date) &&
      !rows.some((row) => row.platform === "apple" && row.date === date && isDailySale(row));
    return appleEmpty ? cell("known", 0) : NONE;
  }
  if (options.app === "all") return cell(downloads.complete ? "known" : "partial", downloads.values[store]);
  return cell("known", downloads.ranks.find((entry) => entry.key === options.app)?.[store] ?? 0);
}

function monthSalesCell(ctx: Context, store: Platform, month: string): TrendCell {
  const { data, options, today } = ctx;
  const summary = summarizeCalendarMonth(data, month, store, today, ctx.byMonth.get(month) ?? []);
  if (!summary.salesRows.length) {
    if (!ctx.filtered) return NONE;
    const full = summarizeCalendarMonth(data, month, store, today, ctx.fullByMonth.get(month) ?? []);
    return full.completeSales ? cell("known", 0) : NONE;
  }
  const state = summary.completeSales ? "known" : summary.hasSales ? "partial" : "none";
  return cell(state, options.metric === "gross" ? summary.gross : summary.netSales);
}

function monthIncome(ctx: Context, store: Platform, month: string): { cell: TrendCell; ranges: IncomePeriodRange[] } {
  const { data } = ctx;
  const previous = addMonths(month, -1);
  const income = summarizeRevenueIncome(data, month, monthRows(ctx.byMonth, previous, month), [store]).perPlatform[store];
  if (!income.rows.length) {
    if (!ctx.filtered) return { cell: NONE, ranges: [] };
    const full = summarizeRevenueIncome(data, month, monthRows(ctx.fullByMonth, previous, month), [store]).perPlatform[store];
    return { cell: full.value !== null ? cell("known", 0, 0) : NONE, ranges: [] };
  }
  const settled = (value: number) => income.basis === "settled" ? value : 0;
  if (income.value !== null) return { cell: cell("known", income.value, settled(income.value)), ranges: income.periodRanges };
  const anyKnown = income.rows.length > income.unknownProceeds + income.missingFx;
  return { cell: anyKnown ? cell("partial", income.partialSum, settled(income.partialSum)) : NONE, ranges: income.periodRanges };
}

const rangesOverlap = (left: IncomePeriodRange[], right: IncomePeriodRange[]) =>
  left.some((a) => right.some((b) => (a.start > b.start ? a.start : b.start) <= (a.end < b.end ? a.end : b.end)));

function datesBetween(start: string, end: string) {
  const dates: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date);
  return dates;
}
function monthsBetween(start: string, end: string) {
  const months: string[] = [];
  for (let month = start.slice(0, 7); month <= end.slice(0, 7); month = addMonths(month, 1)) months.push(month);
  return months;
}

function storeCell(ctx: Context, store: Platform, period: TrendPeriod, unit: TrendUnit): TrendCell | undefined {
  const first = ctx.firstMonth[store];
  if (!first || first > period.end.slice(0, 7)) return undefined;
  const expectedFrom = (value: string) => value.slice(0, 7) >= first;
  const daily = (date: string) => ctx.options.metric === "downloads" ? downloadDayCell(ctx, store, date) : dayCell(ctx, store, date);
  if (unit === "day" || unit === "week" || ctx.options.metric === "downloads")
    return combineCells(datesBetween(period.start, period.end).filter(expectedFrom).map(daily));
  const months = monthsBetween(period.start, period.end).filter(expectedFrom);
  if (ctx.options.metric !== "income") return combineCells(months.map((month) => monthSalesCell(ctx, store, month)));
  const incomes = months.map((month) => monthIncome(ctx, store, month));
  // Calendar and Apple fiscal periods must never be added twice.
  const overlap = incomes.some((left, index) => incomes.slice(index + 1).some((right) => rangesOverlap(left.ranges, right.ranges)));
  return overlap ? { ...NONE, state: "overlap" } : combineCells(incomes.map((item) => item.cell));
}

/** Filtered rows, expected stores and report-collection evidence shared by every chart form. */
function trendContext(data: RevenueData, options: TrendOptions, today: string) {
  const filtered = options.app !== "all";
  const rows = filtered ? data.rows.filter((row) => trendAppKey(data, row) === options.app) : data.rows;
  const selectedStores = options.platform === "all" ? STORES : [options.platform];
  const firstMonth: Partial<Record<Platform, string>> = {};
  const dataMonths: Partial<Record<Platform, string[]>> = {};
  for (const store of selectedStores) {
    const months = options.metric === "downloads"
      ? store === "apple"
        ? rows.filter((row) => row.platform === "apple" && !!row.productType).map((row) => row.period)
        : (data.installReports ?? []).filter((report) => !filtered ||
            trendAppKey(data, { appId: report.appId, appName: report.appId.replace(/^google:/, ""), platform: "google" }) === options.app)
          .map((report) => report.period)
      : rows.filter((row) => row.platform === store).flatMap((row) => [row.period, row.date.slice(0, 7)]);
    const unique = [...new Set(months)].sort();
    if (unique[0]) { firstMonth[store] = unique[0]; dataMonths[store] = unique; }
  }
  const stores = selectedStores.filter((store) => firstMonth[store]);
  const earliest = stores.map((store) => firstMonth[store]!).sort()[0];
  const appleDays = new Set<string>();
  const googleLatest = new Map<string, string>();
  for (const entry of data.imports) {
    const match = /^apple-sales:(\d{4}-\d{2}-\d{2})$/.exec(entry.key);
    if (match) appleDays.add(match[1]);
  }
  for (const row of data.rows) {
    if (!isDailySale(row)) continue;
    if (row.platform === "apple") appleDays.add(row.date);
    else if (reportSource(row) === "google-sales" && (googleLatest.get(row.date.slice(0, 7)) ?? "") < row.date)
      googleLatest.set(row.date.slice(0, 7), row.date);
  }
  const fullByMonth = indexByMonth(data.rows);
  const ctx: Context = { data, options, today, rows, filtered, byMonth: filtered ? indexByMonth(rows) : fullByMonth,
    fullByMonth, appleDays, googleLatest, firstMonth };
  const months = [...new Set(stores.flatMap((store) => dataMonths[store] ?? []))].filter((month) => month <= today.slice(0, 7)).sort();
  return { ctx, stores, earliest, months };
}

export function buildTrendSeries(data: RevenueData, options: TrendOptions, today: string): TrendSeries {
  const { ctx, stores, earliest } = trendContext(data, options, today);
  const points = trendPeriods(options.unit, options.range, today, earliest).map((period) => {
    const cells: Partial<Record<Platform, TrendCell>> = {};
    for (const store of stores) {
      const value = storeCell(ctx, store, period, options.unit);
      if (value) cells[store] = value;
    }
    return { period, stores: cells, total: combineCells(stores.map((store) => cells[store])) };
  });
  return { points, stores, hasBasis: options.metric === "income",
    empty: !points.some((point) => point.total && (point.total.state === "known" || point.total.state === "partial")) };
}

export type CompareOptions = Pick<TrendOptions, "metric" | "platform" | "app">;
export interface ComparePoint { value: number; state: "known" | "partial" }
export interface CompareLine {
  month: string;
  label: string;
  /** Day 1..N of the month, cut at today for the current month; undefined = no report. */
  days: (TrendCell | undefined)[];
  /** Plotted values per day: daily or cumulative; null breaks the line. */
  values: (ComparePoint | null)[];
  total?: TrendCell;
  /** Sum through the same day number as the month in progress, for a fair comparison. */
  sameDays?: TrendCell;
  inProgress: boolean;
}

/** Months that have any report for the chosen metric, store and app. */
export function trendCompareMonths(data: RevenueData, options: CompareOptions, today: string) {
  const { ctx, stores, months } = trendContext(data, { ...options, unit: "day", range: "30d" }, today);
  if (options.metric === "downloads") return months;
  // The comparison is drawn day by day, so only dated reports count; a monthly or fiscal report alone has no daily line.
  const dated = new Set(ctx.rows.filter((row) => stores.includes(row.platform) && (isDailySale(row) ||
    (options.metric === "income" && reportSource(row) === "google-earnings" && row.basis === "settled")))
    .map((row) => row.date.slice(0, 7)));
  return months.filter((month) => dated.has(month));
}

/**
 * Running total that never treats a missing day as zero: the line breaks on a
 * missing day, and every later point is a known lower bound (partial).
 */
export function accumulate(cells: (TrendCell | undefined)[], cumulative: boolean): (ComparePoint | null)[] {
  let running = 0, partial = false;
  return cells.map((cell) => {
    if (!cell || (cell.state !== "known" && cell.state !== "partial")) { partial = true; return null; }
    if (!cumulative) return { value: cell.value, state: cell.state };
    running += cell.value;
    if (cell.state === "partial") partial = true;
    return { value: running, state: partial ? "partial" : "known" };
  });
}

export function buildMonthComparison(data: RevenueData, options: CompareOptions, months: string[], today: string, cumulative: boolean) {
  const { ctx, stores } = trendContext(data, { ...options, unit: "day", range: "30d" }, today);
  const currentMonth = today.slice(0, 7);
  const inProgressDay = months.includes(currentMonth) ? Number(today.slice(8)) : null;
  const lines: CompareLine[] = [...months].sort().filter((month) => month <= currentMonth).map((month) => {
    const last = month === currentMonth ? today : monthEnd(month);
    const days = datesBetween(`${month}-01`, last).map((date) => {
      const period = { key: date, start: date, end: date, short: "", tiny: "", long: "" };
      return combineCells(stores.map((store) => storeCell(ctx, store, period, "day")));
    });
    return {
      month, label: `${Number(month.slice(5))}월`, days, values: accumulate(days, cumulative),
      total: combineCells(days.length ? days.map((day) => day ?? NONE) : []),
      sameDays: inProgressDay && month !== currentMonth ? combineCells(days.slice(0, inProgressDay).map((day) => day ?? NONE)) : undefined,
      inProgress: month === currentMonth,
    };
  });
  // Label years only when the comparison spans more than one year.
  if (new Set(lines.map((line) => line.month.slice(0, 4))).size > 1)
    for (const line of lines) line.label = `${line.month.slice(2, 4)}년 ${Number(line.month.slice(5))}월`;
  return { lines, maxDays: Math.max(0, ...lines.map((line) => Number(monthEnd(line.month).slice(8)))), inProgressDay };
}

/**
 * Which axis labels to print. Up to 12 slots every label is shown; beyond that
 * labels are skipped at a fixed step, but the first, last and selected slots
 * always show and a regular label never crowds one of them.
 */
export function visibleLabels(count: number, selected: number, showAllUpTo = 12) {
  if (count <= showAllUpTo) return Array.from({ length: count }, () => true);
  const step = Math.ceil(count / 7);
  const required = new Set([0, count - 1, selected].filter((index) => index >= 0 && index < count));
  return Array.from({ length: count }, (_, index) => required.has(index) ||
    (index % step === 0 && ![...required].some((other) => other !== index && Math.abs(other - index) < Math.ceil(step / 2))));
}

export interface TrendScale { min: number; max: number; ticks: number[] }
/** Round axis bounds to 1·2·2.5·5 steps that always include zero. */
export function niceScale(low: number, high: number, count = 4): TrendScale {
  const min = Math.min(0, low), max = Math.max(0, high);
  if (min === max) return { min: 0, max: 1, ticks: [0, 1] };
  const rough = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((value) => value >= rough) ?? 10 * power;
  const lower = Math.floor(min / step) * step, upper = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let value = lower; value <= upper + step / 2; value += step) ticks.push(Math.round(value * 1e6) / 1e6);
  return { min: lower, max: upper, ticks };
}

const trim = (value: number) => String(Math.round(value * 10) / 10);
/** Short Korean amount for axes: 9,500 · 1.2만 · 35만 · 1.2억. */
export function shortAmount(value: number) {
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1e8) return `${sign}${trim(abs / 1e8)}억`;
  if (abs >= 1e4) return `${sign}${abs >= 1e6 ? Math.round(abs / 1e4) : trim(abs / 1e4)}만`;
  return `${sign}${money(abs)}`;
}
