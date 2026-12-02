import { describe, expect, it } from "vitest";

import { initialState, reduce } from "../src/renderer/state";

describe("collaboration state", () => {
  it("stores a plan and updates child task status from events", () => {
    const planned = reduce({ ...initialState, runId: "parent-1" }, {
      type: "run.event",
      runId: "parent-1",
      eventName: "orchestration.plan_created",
      data: {
        reason: "需要并行检查",
        tasks: [{ id: "task-1", title: "检查代码", role: "explorer" }],
      },
    });
    expect(planned.collaboration?.status).toBe("waiting_for_approval");
    expect(planned.collaboration?.tasks[0].title).toBe("检查代码");

    const running = reduce({ ...planned, runId: "parent-1" }, {
      type: "run.event",
      runId: "parent-1",
      eventName: "child_run.started",
      data: { task_id: "task-1", child_run_id: "child-1" },
    });
    expect(running.collaboration?.tasks[0].status).toBe("running");
    expect(running.collaboration?.tasks[0].child_run_id).toBe("child-1");
  });

  it("keeps the latest three child progress items and authoritative tool count", () => {
    const planned = reduce({ ...initialState, runId: "parent-1" }, {
      type: "run.event",
      runId: "parent-1",
      eventName: "orchestration.plan_created",
      data: {
        reason: "需要并行检查",
        tasks: [{ id: "task-1", title: "检查代码", role: "explorer" }],
      },
    });
    let state = planned;
    for (const [index, toolCount] of [[1, 1], [2, 2], [3, 3], [4, 4]] as const) {
      state = reduce(state, {
        type: "run.event",
        runId: "parent-1",
        eventName: "child_run.progress",
        data: {
          task_id: "task-1",
          child_run_id: "child-1",
          stage: "tool",
          status: "running",
          title: `步骤 ${index}`,
          summary: `步骤 ${index} 摘要`,
          tool: "workspace.read",
          tool_count: toolCount,
        },
      });
    }

    const task = state.collaboration!.tasks[0] as NonNullable<typeof state.collaboration>["tasks"][number] & {
      latestProgress?: { title: string };
      recentProgress?: Array<{ title: string }>;
      toolCount?: number;
    };
    expect(task.latestProgress?.title).toBe("步骤 4");
    expect(task.recentProgress?.map((item) => item.title)).toEqual(["步骤 2", "步骤 3", "步骤 4"]);
    expect(task.toolCount).toBe(4);

    const failed = reduce(state, {
      type: "run.event",
      runId: "parent-1",
      eventName: "child_run.failed",
      data: { task_id: "task-1", child_run_id: "child-1", error: "读取失败" },
    });
    const failedTask = failed.collaboration!.tasks[0] as typeof task;
    expect(failedTask.status).toBe("failed");
    expect(failedTask.latestProgress?.title).toBe("步骤 4");
  });

  it("运行完成后把协作快照保留在 assistant 消息并清空临时状态", () => {
    let state = reduce({ ...initialState, runId: "parent-1" }, { type: "run.started", runId: "parent-1" });
    state = reduce(state, {
      type: "run.event",
      runId: "parent-1",
      eventName: "orchestration.plan_created",
      data: {
        reason: "需要并行查询",
        tasks: [{ id: "task-1", title: "查询资料", role: "researcher" }],
      },
    });
    state = reduce(state, {
      type: "run.event",
      runId: "parent-1",
      eventName: "assistant.delta",
      data: { content: "最终报告" },
    });
    const completed = reduce(state, {
      type: "run.event",
      runId: "parent-1",
      eventName: "run.completed",
      data: { content: "最终报告" },
    });

    expect(completed.messages.at(-1)).toEqual(expect.objectContaining({
      role: "assistant",
      collaboration: expect.objectContaining({ tasks: expect.any(Array) }),
    }));
    expect(completed.collaboration).toBeNull();
  });

  it("defaults to automatic execution and supports ordinary mode", () => {
    expect(initialState.executionMode).toBe("auto");
    expect(reduce(initialState, { type: "execution.mode", mode: "single" }).executionMode).toBe("single");
  });
});
