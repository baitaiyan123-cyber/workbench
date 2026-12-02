import { useState } from "react";

import { useAppState, useNotify } from "../store";
import type { CollaborationState } from "../types";

const ROLE_LABELS: Record<string, string> = {
  explorer: "Explorer",
  reviewer: "Reviewer",
  researcher: "Researcher",
  implementer: "Implementer",
};

function statusLabel(status: string): string {
  return {
    pending: "等待执行",
    waiting_for_dependencies: "等待依赖",
    running: "执行中",
    succeeded: "已完成",
    failed: "已失败",
    cancelled: "已取消",
    rejected: "已拒绝",
    waiting_for_approval: "等待确认",
    partial_failure: "部分失败",
  }[status] ?? status;
}

function taskProgressFallback(status: string): string {
  if (status === "waiting_for_dependencies") return "等待前置任务";
  if (status === "pending") return "正在准备执行";
  if (status === "waiting_for_approval") return "等待用户确认";
  return "暂无执行摘要";
}

function progressStatusClass(status: string): string {
  if (status === "succeeded") return "succeeded";
  if (status === "failed") return "failed";
  if (status === "waiting") return "waiting";
  return "running";
}

function Chevron({ open, className }: { open: boolean; className: string }) {
  return (
    <span className={`${className}${open ? " open" : ""}`} aria-hidden="true">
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
  );
}

export function CollaborationTrace({
  collaboration: collaborationProp,
  runId,
}: {
  collaboration?: CollaborationState | null;
  runId?: string | null;
}) {
  const state = useAppState();
  const notify = useNotify();
  const [open, setOpen] = useState(true);
  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});
  const collaboration = collaborationProp === undefined ? state.collaboration : collaborationProp;
  const actionRunId = runId ?? collaboration?.parentRunId ?? state.runId;
  if (!collaboration || collaboration.tasks.length === 0) return null;

  const decide = async (accepted: boolean): Promise<void> => {
    if (!actionRunId) return;
    try {
      await window.agentDesktop.decideCollaboration(actionRunId, accepted);
    } catch (error) {
      notify("error", "协作计划处理失败", error instanceof Error ? error.message : "无法处理协作计划");
    }
  };

  const retry = async (taskId: string): Promise<void> => {
    if (!actionRunId) return;
    try {
      await window.agentDesktop.retryCollaborationTask(actionRunId, taskId);
    } catch (error) {
      notify("error", "重试失败", error instanceof Error ? error.message : "无法重试子任务");
    }
  };

  const cancelChild = async (childRunId: string): Promise<void> => {
    try {
      await window.agentDesktop.cancelRun(childRunId);
    } catch (error) {
      notify("error", "停止子任务失败", error instanceof Error ? error.message : "无法停止子任务");
    }
  };

  return (
    <section className="collaboration-trace" aria-label="Agent 协作">
      <button className="collaboration-header" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className={`progress-dot ${progressStatusClass(collaboration.status === "partial_failure" ? "failed" : collaboration.status)}`} aria-hidden="true" />
        <span>Agent 协作</span>
        <span className="collaboration-status">{statusLabel(collaboration.status)}</span>
        <Chevron open={open} className="collaboration-chevron" />
      </button>
      {open ? (
        <div className="collaboration-body">
          {collaboration.reason ? <p className="collaboration-reason">{collaboration.reason}</p> : null}
          {collaboration.status === "waiting_for_approval" ? (
            <div className="collaboration-actions">
              <button type="button" onClick={() => void decide(true)}>确认执行计划</button>
              <button type="button" className="secondary" onClick={() => void decide(false)}>改用普通模式</button>
            </div>
          ) : null}
          <div className="collaboration-tasks">
            {collaboration.tasks.map((task) => {
              const report = task.child_run_id
                ? collaboration.reports.find((item) => item.child_run_id === task.child_run_id)
                : undefined;
              const expanded = Boolean(expandedTasks[task.id]);
              const latestProgress = task.latestProgress;
              const recentProgress = task.recentProgress ?? [];
              return (
                <article className="collaboration-task" key={task.id}>
                  <button
                    type="button"
                    className="collaboration-task-toggle"
                    aria-expanded={expanded}
                    onClick={() => setExpandedTasks((current) => ({ ...current, [task.id]: !expanded }))}
                  >
                    <span className={`progress-dot ${progressStatusClass(task.status)}`} aria-hidden="true" />
                    <span className="collaboration-task-heading">
                      <strong>{task.title}</strong>
                      <span className="collaboration-role">{ROLE_LABELS[task.role] ?? task.role}</span>
                      <span className="collaboration-task-status">{statusLabel(task.status)}</span>
                    </span>
                    <Chevron open={expanded} className="collaboration-task-chevron" />
                  </button>
                  <div className="collaboration-task-progress">
                    <span className={`progress-dot ${progressStatusClass(latestProgress?.status ?? task.status)}`} aria-hidden="true" />
                    <span className="collaboration-task-progress-summary">
                      {latestProgress?.summary || taskProgressFallback(task.status)}
                    </span>
                    {typeof task.toolCount === "number" ? <span className="collaboration-tool-count">{task.toolCount} 次工具调用</span> : null}
                  </div>
                  {expanded && recentProgress.length > 0 ? (
                    <div className="collaboration-task-progress-list">
                      {recentProgress.map((item, index) => (
                        <div className="collaboration-task-progress-item" key={`${item.title}-${index}`}>
                          <span className={`progress-dot ${progressStatusClass(item.status)}`} aria-hidden="true" />
                          <div>
                            <strong>{item.title}</strong>
                            <small>{item.summary || "暂无摘要"}</small>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {report?.summary ? <p className="collaboration-report">{report.summary}</p> : null}
                  {task.error_message ? <p className="collaboration-error">{task.error_message}</p> : null}
                  {task.status === "failed" && task.role !== "implementer" ? (
                    <button type="button" className="collaboration-retry" onClick={() => void retry(task.id)}>重试子任务</button>
                  ) : null}
                  {task.status === "running" && task.child_run_id ? (
                    <button type="button" className="collaboration-retry" onClick={() => void cancelChild(task.child_run_id as string)}>停止子任务</button>
                  ) : null}
                </article>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
