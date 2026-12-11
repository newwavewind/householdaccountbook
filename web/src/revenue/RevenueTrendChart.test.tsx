import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RevenueTrendChart } from "./RevenueTrendChart";
import { demoData } from "./demo";
import { emptyData } from "./model";
import { buildTrendSeries, kstToday } from "./trendSeries";

describe("revenue trend chart", () => {
  it("renders every control and labels each period for screen readers", () => {
    const data = demoData(kstToday().slice(0, 7));
    const html = renderToStaticMarkup(<RevenueTrendChart data={data} onMonth={() => {}} />);
    for (const text of ["수익 추이", "일별", "주별", "월별", "연별", "최근 12개월", "쌓은 막대", "겹친 선", "모든 앱", "보고서 기준 수익"])
      expect(html).toContain(text);
    expect(html).toContain("합계");
    expect(html).toContain("자료 없음");
  });
  it("shows an empty state without reports", () => {
    expect(renderToStaticMarkup(<RevenueTrendChart data={emptyData()} />)).toContain("표시할 보고서가 아직 없어요");
  });
  it("computes every unit for the sample data quickly", () => {
    const data = demoData(kstToday().slice(0, 7));
    const started = performance.now();
    for (const unit of ["day", "week", "month", "year"] as const)
      for (const metric of ["gross", "net", "income", "downloads"] as const)
        buildTrendSeries(data, { unit, range: unit === "day" ? "90d" : unit === "week" ? "26w" : "all", metric, platform: "all", app: "all" }, kstToday());
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
