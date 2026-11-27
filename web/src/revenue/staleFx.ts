import { rateFor, rowCurrenciesNeedingConversion } from "./model";
import type { RevenueData } from "./types";

const FX_SUFFIX = / · 환율 \d+건 확인 필요$/;
const FX_MESSAGE = /환율|기준환율/;

/** Currencies whose conversion is still missing in any stored row, by month. */
export function unresolvedRateKeys(data: RevenueData): string[] {
  const missing = new Set<string>();
  for (const row of data.rows) {
    for (const currency of rowCurrenciesNeedingConversion(row)) {
      if (!rateFor(data, currency, row.period)) missing.add(`${row.period}:${currency}`);
    }
  }
  return [...missing].sort();
}

/**
 * An FX warning written by an earlier sync stays in the log until the next sync.
 * Once every needed rate is present, the warning is stale, so drop it from the log.
 * While a rate is still missing, the log is left alone.
 */
export function clearResolvedFxLogs(data: RevenueData): RevenueData {
  if (unresolvedRateKeys(data).length) return data;
  let changed = false;
  const logs = data.logs.map((log) => {
    const errors = log.detail?.errors ?? [];
    const staleErrors = errors.filter((error) => FX_MESSAGE.test(error));
    if (!FX_SUFFIX.test(log.message) && !staleErrors.length) return log;
    changed = true;
    return {
      ...log,
      message: log.message.replace(FX_SUFFIX, ""),
      ...(log.detail
        ? { detail: { ...log.detail, errors: errors.filter((error) => !FX_MESSAGE.test(error)) } }
        : {}),
    };
  });
  return changed ? { ...data, logs } : data;
}
