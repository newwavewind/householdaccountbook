import { useState } from "react";
import { localDate, money, monthLabel, platformName } from "./model";
import { detectAnomalies, type Anomaly } from "./anomalies";
import {
  buildMonthCloseChecklist,
  monthCloseProgress,
} from "./monthClose";
import {
  buildPayoutCalendar,
  upcomingInDays,
} from "./payoutCalendar";
import type { ConnectorStatus, RevenueData } from "./types";

type Props = {
  data: RevenueData;
  month: string;
  connection: ConnectorStatus | null;
  onDismissAlert: (id: string) => void;
  onToggleCloseItem: (id: string, done: boolean) => void;
  compact?: boolean;
  readOnly?: boolean;
};

export function RevenueInsights({
  data,
  month,
  connection,
  onDismissAlert,
  onToggleCloseItem,
  compact,
  readOnly = false,
}: Props) {
  const dismissed = data.meta?.dismissedAlerts ?? [];
  const anomalies = detectAnomalies(data, month, connection, dismissed);
  const closeItems = buildMonthCloseChecklist(
    data,
    month,
    connection,
    data.logs[0],
  );
  const close = monthCloseProgress(closeItems);
  const [{ from, to }] = useState(() => {
    const now = Date.now();
    return {
      // Local calendar dates: UTC would show yesterday's schedule before 9 a.m. in Korea.
      from: localDate(new Date(now)),
      to: localDate(new Date(now + 45 * 86400000)),
    };
  });
  const cal = buildPayoutCalendar(data, from, to);
  const upcoming = upcomingInDays(cal, 14);

  return (
    <div className={`rev-insights ${compact ? "is-compact" : ""}`}>
      {data.meta?.lastCloudAt ? (
        <p className="rev-insights-cloud">
          클라우드 저장 · {new Date(data.meta.lastCloudAt).toLocaleString("ko-KR")}
        </p>
      ) : null}
      {anomalies.length ? (
        <section className="rev-card rev-insights-alerts">
          <h3>이상·누락 알림</h3>
          <ul>
            {anomalies.map((a: Anomaly) => (
              <li key={a.id} className={`sev-${a.severity}`}>
                <div>
                  <b>{a.title}</b>
                  <p>{a.body}</p>
                </div>
                <button type="button" disabled={readOnly} onClick={() => onDismissAlert(a.id)}>
                  닫기
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="rev-card rev-insights-close">
        <h3>{monthLabel(month)} 마감 체크</h3>
        <div className="rev-insights-progress">
          <span>{close.done}/{close.total}</span>
          <div className="rev-goal-bar">
            <span style={{ width: `${close.pct}%` }} />
          </div>
        </div>
        <ul className="rev-insights-checklist">
          {closeItems.map((item) => (
            <li key={item.id}>
              <label>
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={readOnly || item.auto}
                  onChange={(e) => onToggleCloseItem(item.id, e.target.checked)}
                />
                {item.label}
                {item.hint ? <small>{item.hint}</small> : null}
              </label>
            </li>
          ))}
        </ul>
      </section>
      {!compact && upcoming.length ? (
        <section className="rev-card rev-insights-cal">
          <h3>입금 기록·참고 일정 · 14일</h3>
          <ul>
            {upcoming.map((e) => (
              <li key={e.id}>
                <time>{e.date}</time>
                <span>{platformName[e.platform]}</span>
                <b title={e.note}>{e.title}</b>
                <strong>{e.amount === null ? "미집계" : `₩${money(e.amount)}`}</strong>
              </li>
            ))}
          </ul>
          <p className="rev-caption">자동 참고 일정은 확정 보고서 기준입니다. 실제 입금은 지급 안내 및 입금 기록으로 확인하세요.</p>
        </section>
      ) : null}
    </div>
  );
}
