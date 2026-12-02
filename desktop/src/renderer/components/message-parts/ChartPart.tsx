import { init as initChart } from "echarts";
import { useEffect, useRef } from "react";

import type { MessagePart } from "../../types";

type ChartProps = Omit<Extract<MessagePart, { type: "chart" }>, "type">;

export function ChartPart({ chartType, title, categories, series }: ChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // 流式渲染时每次重新解析 marker 都会生成新的数组引用，按值比较避免图表反复 dispose/init
  const optionKey = JSON.stringify([chartType, title ?? null, categories ?? [], series ?? []]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const chart = initChart(element);
    const safeCategories = categories ?? [];
    const safeSeries = series ?? [];
    const option = chartType === "pie"
      ? {
          ...(title ? { title: { text: title } } : {}),
          series: [{
            type: "pie" as const,
            data: safeCategories.map((category, index) => ({
              name: category,
              value: safeSeries[0]?.values[index] ?? 0,
            })),
          }],
        }
      : {
          ...(title ? { title: { text: title } } : {}),
          xAxis: { type: "category" as const, data: safeCategories },
          yAxis: { type: "value" as const },
          series: safeSeries.map((item) => ({ name: item.name, type: chartType, data: item.values })),
        };
    chart.setOption(option);
    return () => chart.dispose();
  }, [optionKey]);

  return <div className="part-chart" data-testid="part-chart" ref={containerRef} />;
}
