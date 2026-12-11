import { selectRevenueRows } from "./reportSelection";
import type { Platform, RevenueRow } from "./types";

/** Apple paid-app Product Type Identifier values (not in-app subjects). */
const APPLE_PAID_APP_TYPES = new Set(["1", "1F", "1T", "F1"]);

export function paidSaleRows(rows: RevenueRow[], platform: Platform) {
  return selectRevenueRows(rows).rows.filter(row => row.platform === platform && row.gross > 0 && row.refunds === 0)
    .sort((a,b) => (a.chargedAt || a.date).localeCompare(b.chargedAt || b.date) || a.id.localeCompare(b.id));
}
export function saleTime(iso?: string) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(iso) || !Number.isFinite(Date.parse(iso))) return null;
  return new Intl.DateTimeFormat("ko-KR", {timeZone:"Asia/Seoul", year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(new Date(iso));
}
/** Separate subject/product from the parent app so paid-app rows are not mistaken for missing subjects. */
export function saleRecordLabel(row: RevenueRow, appLabel: string) {
  const app = appLabel.trim() || row.appName;
  const product = (row.productName || "").trim();
  const sku = (row.productId || "").trim();
  const distinct = !!product && product !== row.appName && product !== app;
  if (distinct) return { title: product, app };
  const type = (row.productType || "").trim().toUpperCase();
  if (type && APPLE_PAID_APP_TYPES.has(type)) return { title: "앱 유료 구매", app };
  if (sku) return { title: sku, app };
  return { title: "앱 유료 구매", app };
}
