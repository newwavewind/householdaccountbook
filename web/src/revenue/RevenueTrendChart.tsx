import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { money, platformName } from "./model";
import {
  buildTrendSeries, hasTrendDownloads, kstToday, niceScale, shortAmount, trendAppChoices, trendMetricLabels, trendRanges,
  type TrendCell, type TrendMetric, type TrendOptions, type TrendPoint, type TrendStore, type TrendUnit,
} from "./trendSeries";
import type { Platform, RevenueData } from "./types";

type View = "stack" | "line";
const units: [TrendUnit, string][] = [["day", "일별"], ["week", "주별"], ["month", "월별"], ["year", "연별"]];
const storeChoices: [TrendStore, string][] = [["all", "전체"], ["apple", "App Store"], ["google", "Google Play"]];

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

/** One chart for daily, weekly, monthly and yearly figures from the stored store reports. */
export function RevenueTrendChart({ data, onMonth }: { data: RevenueData; onMonth?: (month: string) => void }) {
  const [today] = useState(() => kstToday());
  const [unit, setUnit] = useState<TrendUnit>("month");
  const [ranges, setRanges] = useState<Record<TrendUnit, TrendOptions["range"]>>({ day: "30d", week: "12w", month: "12m", year: "all" });
  const [metricChoice, setMetric] = useState<TrendMetric>("gross");
  const [platform, setPlatform] = useState<TrendStore>("all");
  const [view, setView] = useState<View>("stack");
  const [appChoice, setApp] = useState("all");
  const [selection, setSelection] = useState<{ key: string; index: number } | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const columns = useRef<(HTMLButtonElement | null)[]>([]);
  const apps = useMemo(() => trendAppChoices(data), [data]);
  const downloadsAvailable = useMemo(() => hasTrendDownloads(data), [data]);
  // Choices that disappear after new data arrives fall back instead of showing an empty chart.
  const app = apps.some((choice) => choice.key === appChoice) ? appChoice : "all";
  const metric = metricChoice === "downloads" && !downloadsAvailable ? "gross" : metricChoice;
  const range = ranges[unit];
  const series = useMemo(() => buildTrendSeries(data, { unit, range, metric, platform, app }, today),
    [data, unit, range, metric, platform, app, today]);
  const { points, stores } = series;
  const stacks = points.map((point) => stackSegments(point, stores, series.hasBasis));
  const lineValues = points.flatMap((point) => stores.map((store) => point.stores[store]).filter(hasValue).map((cell) => cell!.value));
  const scale = view === "stack"
    ? niceScale(Math.min(0, ...stacks.map((stack) => stack.down)), Math.max(0, ...stacks.map((stack) => stack.up)))
    : niceScale(Math.min(0, ...lineValues), Math.max(0, ...lineValues));
  const y = (value: number) => (value - scale.min) / (scale.max - scale.min) * 100;
  const optionsKey = [unit, range, metric, platform, app].join("|");
  const lastWithData = points.findLastIndex((point) => hasValue(point.total));
  const selected = selection?.key === optionsKey && selection.index < points.length ? selection.index : lastWithData >= 0 ? lastWithData : points.length - 1;
  const active = points[selected];
  const labelEvery = Math.max(1, Math.ceil(points.length / 7));
  const choose = (index: number, focus = false) => {
    const next = Math.max(0, Math.min(points.length - 1, index));
    setSelection({ key: optionsKey, index: next });
    if (focus) columns.current[next]?.focus();
  };
  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" && event.type === "pointermove" && !event.buttons) return;
    const box = area.current?.getBoundingClientRect();
    if (!box?.width) return;
    choose(Math.floor((event.clientX - box.left) / box.width * points.length));
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const moves: Record<string, number> = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: points.length - 1 };
    if (event.key in moves) { event.preventDefault(); choose(moves[event.key], true); }
  };
  const describe = (point: TrendPoint) => [`${point.period.long}`, `합계 ${cellText(metric, point.total)}`,
    ...(stores.length > 1 ? stores.map((store) => `${platformName[store]} ${cellText(metric, point.stores[store])}`) : []),
    basisText(metric, point.total)].filter(Boolean).join(", ");
  const linePaths = view === "line" ? stores.map((store) => {
    let path = "", open = false;
    points.forEach((point, index) => {
      const cell = point.stores[store];
      if (!hasValue(cell)) { open = false; return; }
      path += `${open ? "L" : "M"}${index + 0.5} ${100 - y(cell!.value)} `;
      open = true;
    });
    return { store, path };
  }) : [];
  const segmentLabel = (store: Platform) => stores.length > 1 || platform !== "all" ? platformName[store] : "";

  return <section className="rtc-card" aria-label="수익 추이 그래프">
    <div className="rtc-heading">
      <div><h2>수익 추이</h2><p>{trendMetricLabels[metric]} · {platform === "all" ? "모든 스토어" : platformName[platform]} · {app === "all" ? "모든 앱" : apps.find((choice) => choice.key === app)?.name}</p></div>
    </div>
    <div className="rtc-controls">
      <div className="rtc-segment" role="group" aria-label="기간 단위">
        {units.map(([value, label]) => <button key={value} type="button" aria-pressed={unit === value} onClick={() => setUnit(value)}>{label}</button>)}
      </div>
      {trendRanges[unit].length > 1 && <div className="rtc-segment" role="group" aria-label="조회 범위">
        {trendRanges[unit].map((option) => <button key={option.value} type="button" aria-pressed={range === option.value}
          onClick={() => setRanges((previous) => ({ ...previous, [unit]: option.value }))}>{option.label}</button>)}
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
      <div className="rtc-segment" role="group" aria-label="그래프 모양">
        <button type="button" aria-pressed={view === "stack"} onClick={() => setView("stack")}>{platform === "all" ? "쌓은 막대" : "막대"}</button>
        <button type="button" aria-pressed={view === "line"} onClick={() => setView("line")}>{platform === "all" ? "겹친 선" : "선"}</button>
      </div>
      <label className="rtc-select"><span>앱</span>
        <select value={app} onChange={(event) => setApp(event.target.value)}>
          <option value="all">모든 앱</option>
          {apps.map((choice) => <option key={choice.key} value={choice.key}>{choice.name}</option>)}
        </select>
      </label>
    </div>

    {series.empty ? <div className="rtc-empty" role="status">이 조건에 표시할 보고서가 아직 없어요. 기간·스토어·앱을 바꾸거나 최신 자료를 가져와 주세요.</div> : <>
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
      <div className="rtc-plot">
        <div className="rtc-axis" aria-hidden>
          {scale.ticks.map((tick) => <span key={tick} style={{ bottom: `${y(tick)}%` }}>{shortAmount(tick)}</span>)}
        </div>
        <div className="rtc-area" ref={area} onPointerDown={scrub} onPointerMove={scrub}>
          {scale.ticks.map((tick) => <i key={tick} className={`rtc-grid ${tick === 0 ? "is-zero" : ""}`} style={{ bottom: `${y(tick)}%` }} aria-hidden />)}
          {view === "line" && <svg className="rtc-lines" viewBox={`0 0 ${points.length} 100`} preserveAspectRatio="none" aria-hidden>
            {linePaths.map(({ store, path }) => <path key={store} className={`is-${store}`} d={path} vectorEffect="non-scaling-stroke" />)}
          </svg>}
          <div className="rtc-columns" role="group" aria-label={`${trendMetricLabels[metric]} 기간별 막대. 왼쪽·오른쪽 화살표로 이동`}>
            {points.map((point, index) => {
              const stack = stacks[index];
              const missing = !hasValue(point.total);
              const zero = !missing && !stack.segments.length;
              return <button key={point.period.key} ref={(node) => { columns.current[index] = node; }} type="button"
                tabIndex={index === selected ? 0 : -1} aria-pressed={index === selected} aria-label={describe(point)}
                className={`rtc-column ${index === selected ? "is-selected" : ""} ${missing ? "is-missing" : ""}`}
                onClick={() => choose(index)} onKeyDown={onKey}>
                {missing && <span className="rtc-nodata" />}
                {zero && <span className="rtc-zero" style={{ bottom: `${y(0)}%` }} />}
                {view === "stack" && stack.segments.map((segment, part) => <span key={part} title={segmentLabel(segment.store)}
                  className={`rtc-bar is-${segment.store} is-${segment.part} ${segment.partial ? "is-partial" : ""}`}
                  style={{ bottom: `${y(segment.from)}%`, height: `${y(segment.to) - y(segment.from)}%` }} />)}
                {view === "line" && stores.map((store) => {
                  const cell = point.stores[store];
                  return hasValue(cell) ? <span key={store} className={`rtc-dot is-${store} ${cell!.state === "partial" ? "is-partial" : ""} ${series.hasBasis && cell!.estimate ? "is-estimate" : ""}`}
                    style={{ bottom: `${y(cell!.value)}%` }} /> : null;
                })}
              </button>;
            })}
          </div>
        </div>
        <div className="rtc-labels" aria-hidden>
          {points.map((point, index) => <span key={point.period.key}>{index % labelEvery === 0 || index === points.length - 1 ? point.period.short : ""}</span>)}
        </div>
      </div>
      <ul className="rtc-legend">
        {stores.map((store) => <li key={store}><i className={`rtc-swatch is-${store}`} aria-hidden />{platformName[store]}</li>)}
        {series.hasBasis && <><li><i className="rtc-swatch is-neutral" aria-hidden />확정</li><li><i className="rtc-swatch is-neutral is-estimate" aria-hidden />예상(빗금{view === "line" ? "·속 빈 점" : ""})</li></>}
        <li><i className="rtc-swatch is-neutral is-partial" aria-hidden />일부 자료</li>
        <li><i className="rtc-swatch is-nodata" aria-hidden />자료 없음</li>
      </ul>
    </>}
    <p className="rtc-caption">
      {unit === "day" || unit === "week"
        ? "날짜는 스토어 보고서 날짜입니다(App Store는 태평양 시간, Google Play는 UTC). 오늘은 한국시간으로 정합니다. "
        : "월·연 합계는 달력월 기준입니다. Apple 확정 수익은 Apple 회계기간을 따릅니다. "}
      외화는 화면의 다른 합계와 같은 월 환율로 바꿉니다. 보고서가 없는 기간은 0원으로 채우지 않고 ‘자료 없음’으로 둡니다.
      {metric === "income" ? " 수익은 스토어가 보고한 내 몫이며 실제 입금액과 다를 수 있어요." : ""}
      {metric === "downloads" ? " 다운로드는 App Store 무료 첫 다운로드와 Google Play 사용자 설치 수입니다." : ""}
    </p>
  </section>;
}
