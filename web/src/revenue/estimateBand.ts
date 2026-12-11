import { amounts } from "./model";
import { selectRevenueRows } from "./reportSelection";
import type { Platform, RevenueData, RevenueRow } from "./types";

export type EstimateBand = {
  platform: Platform;
  month: string;
  estimate: number;
  low: number;
  high: number;
  samples: number;
};
export type EstimateGap = {
  platform: Platform;
  month: string;
  estimate: number;
  samples: number;
};

/** Fewer comparable months than this and a range would only repeat one guess. */
export const MIN_BAND_SAMPLES = 2;

function proceedsByPlatformMonth(rows: RevenueRow[], data: RevenueData) {
  const totals = new Map<string, { platform: Platform; month: string; proceeds: number }>();
  for (const row of rows) {
    const value = amounts(row, data);
    if (!value) continue;
    const key = `${row.platform}|${row.period}`;
    const entry = totals.get(key) ?? { platform: row.platform, month: row.period, proceeds: 0 };
    entry.proceeds += value.proceeds;
    totals.set(key, entry);
  }
  return totals;
}

/**
 * Past months where both a store estimate and its final figure exist show how far
 * estimates have landed from the final number. Those ratios bound months that are
 * still estimate-only. A platform with too few comparable months gets a gap, not a guess.
 */
export function estimateBands(data: RevenueData): { bands: EstimateBand[]; gaps: EstimateGap[] } {
  const estimates = proceedsByPlatformMonth(selectRevenueRows(data.rows, "estimate").rows, data);
  const settled = proceedsByPlatformMonth(selectRevenueRows(data.rows, "settled").rows, data);
  const ratios: Record<Platform, number[]> = { apple: [], google: [] };
  for (const [key, estimate] of estimates) {
    const final = settled.get(key);
    if (estimate.proceeds > 0 && final && final.proceeds > 0) ratios[estimate.platform].push(final.proceeds / estimate.proceeds);
  }
  const bands: EstimateBand[] = [];
  const gaps: EstimateGap[] = [];
  for (const [key, estimate] of estimates) {
    if (estimate.proceeds <= 0 || settled.get(key)?.proceeds) continue;
    const samples = ratios[estimate.platform];
    if (samples.length < MIN_BAND_SAMPLES) {
      gaps.push({ platform: estimate.platform, month: estimate.month, estimate: estimate.proceeds, samples: samples.length });
      continue;
    }
    bands.push({
      platform: estimate.platform,
      month: estimate.month,
      estimate: estimate.proceeds,
      low: estimate.proceeds * Math.min(...samples),
      high: estimate.proceeds * Math.max(...samples),
      samples: samples.length,
    });
  }
  const byMonth = (a: { month: string; platform: string }, b: { month: string; platform: string }) =>
    a.month.localeCompare(b.month) || a.platform.localeCompare(b.platform);
  return { bands: bands.sort(byMonth), gaps: gaps.sort(byMonth) };
}
