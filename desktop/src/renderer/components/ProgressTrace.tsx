import { Fragment, useEffect, useState } from "react";

import type { ProgressItem } from "../state";
import { progressCopy } from "../progress-copy";

const STATUSES = ["running", "waiting", "succeeded", "failed", "blocked"];

function normalizeStatus(status: string): string {
  return STATUSES.includes(status) ? status : "running";
}

function firstLine(text: string): string {
  const line = text.split("\n").find((value) => value.trim());
  return (line ?? "").trim();
}

function OutputBlock({ item }: { item: ProgressItem }) {
  const [open, setOpen] = useState(false);
  if (item.output == null && typeof item.exitCode !== "number") return null;

  const failed =
    item.status === "failed" ||
    (typeof item.exitCode === "number" && item.exitCode !== 0);
  const label =
    failed && typeof item.exitCode === "number" ? `命令输出 · 退出码 ${item.exitCode}` : "命令输出";

  return (
    <div className="progress-output">
      <button
        className="progress-output-toggle"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="progress-output-chevron" aria-hidden="true">{open ? "⌄" : "›"}</span>
        {label}
      </button>
      {open ? (
        <pre className="progress-output-body">{item.output || "（无输出）"}</pre>
      ) : null}
    </div>
  );
}

function ReasoningBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="progress-reasoning">
      <button
        className="progress-reasoning-toggle"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="progress-reasoning-chevron" aria-hidden="true">{open ? "⌄" : "›"}</span>
        推理过程
      </button>
      {open ? <div className="progress-reasoning-body">{text}</div> : null}
    </div>
  );
}

export function ProgressTrace({
  progress,
  reasoning,
  processing,
  durationMs,
}: {
  progress: ProgressItem[];
  reasoning: Record<string, string>;
  processing: boolean;
  durationMs?: number;
}) {
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(processing);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!processing) return;
    setStarted(true);
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [processing]);

  const seconds = processing
    ? (started ? elapsed : null)
    : typeof durationMs === "number"
      ? Math.max(0, Math.floor(durationMs / 1000))
      : started
        ? elapsed
        : null;

  const items = progress.length > 0
    ? progress
    : [{ stage: "", status: "running", title: "处理中", summary: "Agent 正在分析任务" }];
  const latest = items[items.length - 1];
  const latestStatus = normalizeStatus(latest.status);
  const latestCopy = progressCopy(latest);
  const previewReasoning = latest.stepId ? firstLine(reasoning[latest.stepId] ?? "") : "";

  return (
    <section className="progress-trace" aria-label="分析与执行过程">
      <button
        className="progress-trace-header"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="progress-trace-status">
          <span className={`progress-dot ${latestStatus}`} aria-hidden="true" />
          <span className="progress-trace-status-text">{processing ? "执行中" : "已完成"}</span>
          {items.length > 1 ? <span className="progress-trace-count">{items.length} 步</span> : null}
          {seconds !== null ? <span className="progress-trace-duration">{seconds} 秒</span> : null}
        </span>
        <span className={`progress-trace-chevron${open ? " open" : ""}`} aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3.5 6 8 10.5 12.5 6"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>
      {open ? (
        <div className="progress-trace-list">
          {items.map((item, index) => {
            const status = normalizeStatus(item.status);
            const copy = progressCopy(item);
            const startsStep = Boolean(item.stepId) && items[index - 1]?.stepId !== item.stepId;
            const reasoningText = item.stepId ? reasoning[item.stepId] : undefined;
            return (
              <Fragment key={`${index}-${copy.title}`}>
                <div className={`progress-item ${status}`}>
                  <span className="progress-dot" />
                  <div>
                    <span className="progress-title">{copy.title}</span>
                    <small>{copy.summary}</small>
                  </div>
                </div>
                <OutputBlock item={{ ...item, status }} />
                {startsStep && reasoningText ? <ReasoningBlock text={reasoningText} /> : null}
              </Fragment>
            );
          })}
        </div>
      ) : (
        <div className="progress-trace-preview">
          <div className={`progress-item ${latestStatus}`}>
            <span className="progress-dot" />
            <span className="progress-title">{latestCopy.title}</span>
          </div>
          {previewReasoning ? (
            <p className="progress-preview-reasoning">
              <span className="progress-preview-label">推理过程 · </span>
              <span className="progress-preview-text">{previewReasoning}</span>
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
