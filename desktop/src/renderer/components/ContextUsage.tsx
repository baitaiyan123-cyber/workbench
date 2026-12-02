import { formatTokenCount } from "../lib/format";
import { useAppState } from "../store";

const SIZE = 16;
const STROKE = 2.5;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function ringColor(ratio: number): string {
  if (ratio >= 0.9) return "#d95f5d";
  if (ratio >= 0.7) return "#d9a441";
  return "#57a879";
}

export function ContextUsage() {
  const { contextUsage } = useAppState();
  if (!contextUsage) return null;

  const ratio = Math.min(1, Math.max(0, contextUsage.contextUsageRatio));
  const dash = CIRCUMFERENCE * ratio;
  const percent = contextUsage.contextUsagePercent.toFixed(1);
  const detail = `${formatTokenCount(contextUsage.inputTokens)}/${formatTokenCount(contextUsage.contextWindowTokens)}`;
  const compression = contextUsage.compressionCount > 0 ? ` · 压缩 ${contextUsage.compressionCount} 次` : "";

  return (
    <div className="context-usage">
      <button type="button" className="context-ring" aria-label={`上下文使用率 ${percent}%`}>
        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
          <circle className="context-ring-track" cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" strokeWidth={STROKE} />
          <circle
            className="context-ring-value"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            stroke={ringColor(ratio)}
            strokeDasharray={`${dash} ${CIRCUMFERENCE}`}
            strokeLinecap="round"
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
          />
        </svg>
      </button>
      <span className="context-tooltip" role="tooltip">
        {`${percent}% · ${detail} 上下文已使用${compression}`}
      </span>
    </div>
  );
}
