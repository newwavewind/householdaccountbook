import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { money, platformName } from "./model";
import {
  buildMonthComparison, buildTrendSeries, hasTrendDownloads, kstToday, niceScale, shortAmount, trendAppChoices,
  trendCompareMonths, trendMetricLabels, trendRanges, visibleLabels,
  type ComparePoint, type TrendCell, type TrendMetric, type TrendOptions, type TrendPoint, type TrendScale, type TrendStore, type TrendUnit,
} from "./trendSeries";
import type { Platform, RevenueData } from "./types";

type View = "stack" | "line";
type ChartUnit = TrendUnit | "compare";
type Slot = { month: string; slot: number };
const units: [ChartUnit, string][] = [["day", "일별"], ["week", "주별"], ["month", "월별"], ["year", "연별"], ["compare", "월 비교"]];
const storeChoices: [TrendStore, string][] = [["all", "전체"], ["apple", "App Store"], ["google", "Google Play"]];
/** Four lines at most: three validated hues plus the neutral ink slot stay distinguishable in every pair. */
const MAX_COMPARE = 4;

const amountText = (metric: TrendMetric, value: number) => metric === "downloads" ? `${money(value)}건` : `₩${money(value)}`;
function cellText(metric: TrendMetric, cell?: TrendCell) {
  if (!cell || cell.state === "none") return "자료 없음";
  if (cell.state === "overlap") return "보고서 기간이 겹쳐 합산 보류";
  return `${amountText(metric, cell.value)}${cell.state === "partial" ? " (일부 자료)" : ""}`;
}
function basisText(metric: TrendMetric, cell?: TrendCell) {
  if (metric !== "income" || !cell || (cell.state !== "known" && cell.state !== "partial")) return "";
  if (!cell.estimate) return cell.value ? "확정" : "";
  if (!cell.settled) return "예상";
  return `확정 ${amountText(metric, cell.settled)} · 예상 ${amountText(metric, cell.estimate)}`;
}
const hasValue = (cell?: TrendCell) => !!cell && (cell.state === "known" || cell.state === "partial");
const pointText = (metric: TrendMetric, point: ComparePoint | null) =>
  point ? `${amountText(metric, point.value)}${point.state === "partial" ? " (일부 자료)" : ""}` : "자료 없음";

interface Segment { store: Platform; part: "settled" | "estimate" | "value"; from: number; to: number; partial: boolean }
function stackSegments(point: TrendPoint, stores: Platform[], basis: boolean) {
  const segments: Segment[] = [];
  let up = 0, down = 0;
  for (const store of stores) {
    const cell = point.stores[store];
    if (!hasValue(cell)) continue;
    const parts = basis ? [["settled", cell!.settled], ["estimate", cell!.estimate]] as const : [["value", cell!.value]] as const;
    for (const [part, value] of parts) {
      if (!value) continue;
      if (value > 0) { segments.push({ store, part, from: up, to: up + value, partial: cell!.state === "partial" }); up += value; }
      else { segments.push({ store, part, from: down + value, to: down, partial: cell!.state === "partial" }); down += value; }
    }
  }
  return { segments, up, down };
}

/** Line pieces between neighbouring values; dashed when either end is only a partial figure, broken where data is missing. */
function lineSegments(values: (ComparePoint | null)[], y: (value: number) => number) {
  const pieces: { x1: number; y1: number; x2: number; y2: number; partial: boolean }[] = [];
  values.forEach((point, index) => {
    const next = values[index + 1];
    if (point && next) pieces.push({ x1: index + 0.5, y1: 100 - y(point.value), x2: index + 1.5, y2: 100 - y(next.value),
      partial: point.state === "partial" || next.state === "partial" });
  });
  return pieces;
}
const isolated = (values: (ComparePoint | null)[], index: number) => !!values[index] && !values[index - 1] && !values[index + 1];

/**
 * Shared plot: grid, then the selection guide and "no data" bands, then lines,
 * then the marks and transparent hit columns. Nothing drawn for selection or
 * missing data sits above a line, dot or bar.
 */
function Plot({ count, scale, selected, choose, label, describe, missing, lines, marks, labels, showAllUpTo }: {
  count: number; scale: TrendScale; selected: number; choose: (index: number, focus?: boolean) => void;
  label: string; describe: (index: number) => string; missing: (index: number) => boolean;
  lines: ReactNode; marks: (index: number) => ReactNode; labels: { short: string; tiny: string }[]; showAllUpTo?: number;
}) {
  const area = useRef<HTMLDivElement>(null);
  const columns = useRef<(HTMLButtonElement | null)[]>([]);
  const y = (value: number) => (value - scale.min) / (scale.max - scale.min) * 100;
  const move = (index: number, focus = false) => {
    const next = Math.max(0, Math.min(count - 1, index));
    choose(next);
    if (focus) columns.current[next]?.focus();
  };
  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" && event.type === "pointermove" && !event.buttons) return;
    const box = area.current?.getBoundingClientRect();
    if (!box?.width) return;
    move(Math.floor((event.clientX - box.left) / box.width * count));
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const moves: Record<string, number> = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: count - 1 };
    if (event.key in moves) { event.preventDefault(); move(moves[event.key], true); }
  };
  const shown = visibleLabels(count, selected, showAllUpTo);
  const slot = (index: number) => ({ left: `${index / count * 100}%`, width: `${100 / count}%` });
  return <div className="rtc-plot">
    <div className="rtc-axis" aria-hidden>
      {scale.ticks.map((tick) => <span key={tick} style={{ bottom: `${y(tick)}%` }}>{shortAmount(tick)}</span>)}
    </div>
    <div className="rtc-area" ref={area} onPointerDown={scrub} onPointerMove={scrub}>
      {scale.ticks.map((tick) => <i key={tick} className={`rtc-grid ${tick === 0 ? "is-zero" : ""}`} style={{ bottom: `${y(tick)}%` }} aria-hidden />)}
      <div className="rtc-under" aria-hidden>
        {Array.from({ length: count }, (_, index) => missing(index) ? <span key={index} className="rtc-nodata" style={slot(index)} /> : null)}
        {selected >= 0 && selected < count && <span className="rtc-cursor" style={{ left: `${(selected + 0.5) / count * 100}%` }} />}
      </div>
      <svg className="rtc-lines" viewBox={`0 0 ${count} 100`} preserveAspectRatio="none" aria-hidden>{lines}</svg>
      <div className="rtc-columns" role="group" aria-label={`${label}. 왼쪽·오른쪽 화살표로 이동`}>
        {Array.from({ length: count }, (_, index) => <button key={index} ref={(node) => { columns.current[index] = node; }} type="button"
          tabIndex={index === selected ? 0 : -1} aria-pressed={index === selected} aria-label={describe(index)}
          className="rtc-column" onClick={() => move(index)} onKeyDown={onKey}>{marks(index)}</button>)}
      </div>
    </div>
    <div className="rtc-labels" aria-hidden>
      {labels.map((item, index) => <span key={index} className={index === selected ? "is-selected" : ""}>
        {shown[index] ? <><span className="rtc-label-full">{item.short}</span><span className="rtc-label-tiny">{item.tiny}</span></> : null}
      </span>)}
    </div>
  </div>;
}

/** One chart for daily, weekly, monthly and yearly figures, plus a day-by-day comparison of chosen months. */
export function RevenueTrendChart({ data, onMonth, initialUnit = "month" }: { data: RevenueData; onMonth?: (month: string) => void; initialUnit?: ChartUnit }) {
  const [today] = useState(() => kstToday());
  const [unit, setUnit] = useState<ChartUnit>(initialUnit);
  const [ranges, setRanges] = useState<Record<TrendUnit, TrendOptions["range"]>>({ day: "30d", week: "12w", month: "12m", year: "all" });
  const [metricChoice, setMetric] = useState<TrendMetric>("gross");
  const [platform, setPlatform] = useState<TrendStore>("all");
  const [view, setView] = useState<View>("stack");
  const [appChoice, setApp] = useState("all");
  const [cumulative, setCumulative] = useState(true);
  const [slotChoice, setSlots] = useState<Slot[] | null>(null);
  const [selection, setSelection] = useState<{ key: string; index: number } | null>(null);
  const apps = useMemo(() => trendAppChoices(data), [data]);
  const downloadsAvailable = useMemo(() => hasTrendDownloads(data), [data]);
  // Choices that disappear after new data arrives fall back instead of showing an empty chart.
  const app = apps.some((choice) => choice.key === appChoice) ? appChoice : "all";
  const metric = metricChoice === "downloads" && !downloadsAvailable ? "gross" : metricChoice;
  const compare = unit === "compare";
  const trendUnit: TrendUnit = compare ? "day" : unit;
  const range = ranges[trendUnit];
  const series = useMemo(() => compare ? null : buildTrendSeries(data, { unit: trendUnit, range, metric, platform, app }, today),
    [compare, data, trendUnit, range, metric, platform, app, today]);
  const compareMonths = useMemo(() => compare ? trendCompareMonths(data, { metric, platform, app }, today) : [],
    [compare, data, metric, platform, app, today]);
  const slots = useMemo(() => {
    const kept = (slotChoice ?? []).filter((item) => compareMonths.includes(item.month));
    return kept.length ? kept : compareMonths.slice(-MAX_COMPARE).reverse().map((month, slot) => ({ month, slot }));
  }, [slotChoice, compareMonths]);
  const comparison = useMemo(() => compare ? buildMonthComparison(data, { metric, platform, app }, slots.map((item) => item.month), today, cumulative) : null,
    [compare, data, metric, platform, app, slots, today, cumulative]);
  const slotOf = (month: string) => slots.find((item) => item.month === month)?.slot ?? 0;
  const toggleMonth = (month: string) => {
    const on = slots.some((item) => item.month === month);
    if (on && slots.length === 1) return;
    if (!on && slots.length >= MAX_COMPARE) return;
    const used = new Set(slots.map((item) => item.slot));
    setSlots(on ? slots.filter((item) => item.month !== month)
      : [...slots, { month, slot: [0, 1, 2, 3].find((slot) => !used.has(slot)) ?? 0 }]);
  };

  const optionsKey = [unit, range, metric, platform, app, cumulative, slots.map((item) => item.month).join(",")].join("|");
  const pick = (fallback: number, count: number) =>
    selection?.key === optionsKey && selection.index < count ? selection.index : fallback;
  const choose = (index: number) => setSelection({ key: optionsKey, index });
  const subtitle = `${trendMetricLabels[metric]} · ${platform === "all" ? "모든 스토어" : platformName[platform]} · ${app === "all" ? "모든 앱" : apps.find((choice) => choice.key === app)?.name}`;

  const controls = <div className="rtc-controls">
    <div className="rtc-segment" role="group" aria-label="기간 단위">
      {units.map(([value, label]) => <button key={value} type="button" aria-pressed={unit === value} onClick={() => setUnit(value)}>{label}</button>)}
    </div>
    {compare ? <div className="rtc-segment" role="group" aria-label="값 보기">
      <button type="button" aria-pressed={cumulative} onClick={() => setCumulative(true)}>그 날까지 누적</button>
      <button type="button" aria-pressed={!cumulative} onClick={() => setCumulative(false)}>하루 값</button>
    </div> : trendRanges[trendUnit].length > 1 && <div className="rtc-segment" role="group" aria-label="조회 범위">
      {trendRanges[trendUnit].map((option) => <button key={option.value} type="button" aria-pressed={range === option.value}
        onClick={() => setRanges((previous) => ({ ...previous, [trendUnit]: option.value }))}>{option.label}</button>)}
    </div>}
    <label className="rtc-select"><span>지표</span>
      <select value={metric} onChange={(event) => setMetric(event.target.value as TrendMetric)}>
        {(Object.keys(trendMetricLabels) as TrendMetric[]).filter((value) => value !== "downloads" || downloadsAvailable)
          .map((value) => <option key={value} value={value}>{trendMetricLabels[value]}</option>)}
      </select>
    </label>
    <div className="rtc-segment" role="group" aria-label="스토어">
      {storeChoices.map(([value, label]) => <button key={value} type="button" aria-pressed={platform === value} onClick={() => setPlatform(value)}>{label}</button>)}
    </div>
    {!compare && <div className="rtc-segment" role="group" aria-label="그래프 모양">
      <button type="button" aria-pressed={view === "stack"} onClick={() => setView("stack")}>{platform === "all" ? "쌓은 막대" : "막대"}</button>
      <button type="button" aria-pressed={view === "line"} onClick={() => setView("line")}>{platform === "all" ? "겹친 선" : "선"}</button>
    </div>}
    <label className="rtc-select"><span>앱</span>
      <select value={app} onChange={(event) => setApp(event.target.value)}>
        <option value="all">모든 앱</option>
        {apps.map((choice) => <option key={choice.key} value={choice.key}>{choice.name}</option>)}
      </select>
    </label>
  </div>;

  const caption = <p className="rtc-caption">
    {unit === "day" || unit === "week" || compare
      ? "날짜는 스토어 보고서 날짜입니다(App Store는 태평양 시간, Google Play는 UTC). 오늘은 한국시간으로 정합니다. "
      : "월·연 합계는 달력월 기준입니다. Apple 확정 수익은 Apple 회계기간을 따릅니다. "}
    외화는 화면의 다른 합계와 같은 월 환율로 바꿉니다. 보고서가 없는 기간은 0원으로 채우지 않고 ‘자료 없음’으로 두며, 선은 그곳에서 끊깁니다.
    {compare && cumulative ? " 누적 선은 자료 없는 날 다음부터 점선으로 이어지며, 그 값은 빠진 날을 뺀 합계입니다." : ""}
    {metric === "income" ? " 수익은 스토어가 보고한 내 몫이며 실제 입금액과 다를 수 있어요." : ""}
    {metric === "downloads" ? " 다운로드는 App Store 무료 첫 다운로드와 Google Play 사용자 설치 수입니다." : ""}
  </p>;

  if (compare && comparison) {
    const { lines, maxDays, inProgressDay } = comparison;
    const values = lines.flatMap((line) => line.values.filter((point): point is ComparePoint => !!point).map((point) => point.value));
    const scale = niceScale(Math.min(0, ...values), Math.max(0, ...values));
    const y = (value: number) => (value - scale.min) / (scale.max - scale.min) * 100;
    const lastDay = Math.max(0, ...lines.map((line) => line.values.findLastIndex((point) => !!point)));
    const selected = pick(lastDay, maxDays);
    const empty = !values.length;
    const dayText = (line: (typeof lines)[number], index: number) => index < line.days.length ? pointText(metric, line.values[index])
      : line.inProgress ? "아직 오지 않은 날" : "그 달에 없는 날짜";
    return <section className="rtc-card" aria-label="수익 추이 그래프">
      <div className="rtc-heading"><div><h2>수익 추이</h2><p>{subtitle} · 월 비교({cumulative ? "그 날까지 누적" : "하루 값"})</p></div></div>
      {controls}
      <div className="rtc-chips" role="group" aria-label={`비교할 달 (최대 ${MAX_COMPARE}개)`}>
        {compareMonths.map((month) => {
          const on = slots.some((item) => item.month === month);
          const blocked = (on && slots.length === 1) || (!on && slots.length >= MAX_COMPARE);
          return <button key={month} type="button" aria-pressed={on} aria-disabled={blocked || undefined}
            title={blocked ? on ? "한 달 이상은 켜 두어야 해요" : `한 번에 ${MAX_COMPARE}개 달까지 비교할 수 있어요` : undefined}
            className={on ? `is-m${slotOf(month)}` : ""} onClick={() => toggleMonth(month)}>
            {on && <i className={`rtc-swatch is-m${slotOf(month)}`} aria-hidden />}{month.slice(2, 4)}년 {Number(month.slice(5))}월
          </button>;
        })}
        <small>{slots.length >= MAX_COMPARE ? `${MAX_COMPARE}개까지 비교할 수 있어요. 다른 달을 보려면 하나를 끄세요.` : "누르면 켜고 끌 수 있어요."}</small>
      </div>
      {empty ? <div className="rtc-empty" role="status">고른 달에 표시할 보고서가 아직 없어요.</div> : <>
        <div className="rtc-detail" aria-live="polite">
          <div className="rtc-detail-head"><b>{selected + 1}일{cumulative ? "까지 누적" : ""}</b></div>
          <ul className="rtc-compare-values">{lines.map((line) => <li key={line.month}><i className={`rtc-swatch is-m${slotOf(line.month)}`} aria-hidden />
            <span>{line.label}</span>
            <b>{dayText(line, selected)}</b></li>)}</ul>
        </div>
        <Plot count={maxDays} scale={scale} selected={selected} choose={choose} showAllUpTo={12}
          label={`${trendMetricLabels[metric]} 월 비교, 날짜별`}
          labels={Array.from({ length: maxDays }, (_, index) => ({ short: `${index + 1}일`, tiny: String(index + 1) }))}
          missing={() => false}
          describe={(index) => [`${index + 1}일`, ...lines.map((line) => `${line.label} ${dayText(line, index)}`)].join(", ")}
          lines={lines.flatMap((line) => lineSegments(line.values, y).map((piece, index) =>
            <line key={`${line.month}-${index}`} className={`rtc-line is-m${slotOf(line.month)} ${piece.partial ? "is-partial" : ""}`}
              x1={piece.x1} y1={piece.y1} x2={piece.x2} y2={piece.y2} vectorEffect="non-scaling-stroke" />))}
          marks={(index) => lines.map((line) => {
            const point = line.values[index];
            if (!point || (index !== selected && !isolated(line.values, index) && index !== line.values.length - 1)) return null;
            return <span key={line.month} className={`rtc-dot is-m${slotOf(line.month)} ${point.state === "partial" ? "is-partial" : ""}`} style={{ bottom: `${y(point.value)}%` }} />;
          })} />
        <ul className="rtc-legend rtc-compare-legend">
          {lines.map((line) => <li key={line.month}><i className={`rtc-swatch is-m${slotOf(line.month)}`} aria-hidden />
            <b>{line.label}{line.inProgress ? ` (${inProgressDay}일까지)` : ""}</b>
            <span>{line.inProgress ? "지금까지" : "한 달"} {cellText(metric, line.total)}</span>
            {line.sameDays && <span>· {inProgressDay}일까지 {cellText(metric, line.sameDays)}</span>}</li>)}
          <li><i className="rtc-swatch is-neutral is-dashed" aria-hidden />점선: 일부 자료</li>
        </ul>
      </>}
      {caption}
    </section>;
  }

  const { points, stores, hasBasis } = series!;
  const stacks = points.map((point) => stackSegments(point, stores, hasBasis));
  const storeValues = (store: Platform) => points.map((point) => {
    const cell = point.stores[store];
    return hasValue(cell) ? { value: cell!.value, state: cell!.state as ComparePoint["state"] } : null;
  });
  const lineValues = view === "line" ? stores.flatMap((store) => storeValues(store).filter((point): point is ComparePoint => !!point).map((point) => point.value)) : [];
  const scale = view === "stack"
    ? niceScale(Math.min(0, ...stacks.map((stack) => stack.down)), Math.max(0, ...stacks.map((stack) => stack.up)))
    : niceScale(Math.min(0, ...lineValues), Math.max(0, ...lineValues));
  const y = (value: number) => (value - scale.min) / (scale.max - scale.min) * 100;
  const lastWithData = points.findLastIndex((point) => hasValue(point.total));
  const selected = pick(lastWithData >= 0 ? lastWithData : points.length - 1, points.length);
  const active = points[selected];
  const describe = (index: number) => {
    const point = points[index];
    return [point.period.long, `합계 ${cellText(metric, point.total)}`,
      ...(stores.length > 1 ? stores.map((store) => `${platformName[store]} ${cellText(metric, point.stores[store])}`) : []),
      basisText(metric, point.total)].filter(Boolean).join(", ");
  };
  const segmentLabel = (store: Platform) => stores.length > 1 || platform !== "all" ? platformName[store] : "";
  const storeLines = view === "line" ? stores.map((store) => ({ store, values: storeValues(store) })) : [];
  // A store gap with data on both sides is shown as a short dashed tick on the zero line, so a break never looks like a drop.
  const gapTick = (values: (ComparePoint | null)[], index: number) =>
    !values[index] && values.slice(0, index).some(Boolean) && values.slice(index + 1).some(Boolean);

  return <section className="rtc-card" aria-label="수익 추이 그래프">
    <div className="rtc-heading"><div><h2>수익 추이</h2><p>{subtitle}</p></div></div>
    {controls}
    {series!.empty ? <div className="rtc-empty" role="status">이 조건에 표시할 보고서가 아직 없어요. 기간·스토어·앱을 바꾸거나 최신 자료를 가져와 주세요.</div> : <>
      <div className="rtc-detail" aria-live="polite">
        {active && <>
          <div className="rtc-detail-head"><b>{active.period.long}</b>
            {unit === "month" && onMonth && <button type="button" onClick={() => onMonth(active.period.key)}>이 달 판매 내역 ↗</button>}</div>
          <strong className={hasValue(active.total) ? "" : "is-missing"}>{cellText(metric, active.total)}</strong>
          {basisText(metric, active.total) && <small>{basisText(metric, active.total)}</small>}
          {stores.length > 1 && <ul>{stores.map((store) => <li key={store}><i className={`rtc-swatch is-${store}`} aria-hidden />
            <span>{platformName[store]}</span><b>{cellText(metric, active.stores[store])}</b>
            {basisText(metric, active.stores[store]) && <small>{basisText(metric, active.stores[store])}</small>}</li>)}</ul>}
        </>}
      </div>
      <Plot count={points.length} scale={scale} selected={selected} choose={choose} describe={describe}
        showAllUpTo={unit === "month" ? 24 : 12}
        label={`${trendMetricLabels[metric]} 기간별 ${view === "stack" ? "막대" : "선"}`}
        labels={points.map((point) => point.period)}
        missing={(index) => !hasValue(points[index].total)}
        lines={storeLines.flatMap(({ store, values }) => lineSegments(values, y).map((piece, index) =>
          <line key={`${store}-${index}`} className={`rtc-line is-${store} ${piece.partial ? "is-partial" : ""}`}
            x1={piece.x1} y1={piece.y1} x2={piece.x2} y2={piece.y2} vectorEffect="non-scaling-stroke" />))}
        marks={(index) => {
          const point = points[index];
          const stack = stacks[index];
          const zero = hasValue(point.total) && !stack.segments.length && view === "stack";
          return <>
            {zero && <span className="rtc-zero" style={{ bottom: `${y(0)}%` }} />}
            {view === "stack" && stack.segments.map((segment, part) => <span key={part} title={segmentLabel(segment.store)}
              className={`rtc-bar is-${segment.store} is-${segment.part} ${segment.partial ? "is-partial" : ""}`}
              style={{ bottom: `${y(segment.from)}%`, height: `${y(segment.to) - y(segment.from)}%` }} />)}
            {storeLines.map(({ store, values }) => {
              const cell = point.stores[store];
              if (hasValue(cell)) return <span key={store} className={`rtc-dot is-${store} ${cell!.state === "partial" ? "is-partial" : ""} ${hasBasis && cell!.estimate ? "is-estimate" : ""}`}
                style={{ bottom: `${y(cell!.value)}%` }} />;
              return gapTick(values, index) ? <span key={store} className={`rtc-gap is-${store}`} style={{ bottom: `${y(0)}%` }} /> : null;
            })}
          </>;
        }} />
      <ul className="rtc-legend">
        {stores.map((store) => <li key={store}><i className={`rtc-swatch is-${store}`} aria-hidden />{platformName[store]}</li>)}
        {hasBasis && <><li><i className="rtc-swatch is-neutral" aria-hidden />확정</li><li><i className="rtc-swatch is-neutral is-estimate" aria-hidden />예상(빗금{view === "line" ? "·속 빈 점" : ""})</li></>}
        <li><i className={`rtc-swatch is-neutral ${view === "line" ? "is-dashed" : "is-partial"}`} aria-hidden />일부 자료{view === "line" ? "(점선·흐린 점)" : ""}</li>
        <li><i className="rtc-swatch is-nodata" aria-hidden />자료 없음{view === "line" ? "(선이 끊김·바닥 짧은 점선)" : ""}</li>
      </ul>
    </>}
    {caption}
  </section>;
}
