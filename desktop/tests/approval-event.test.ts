import { describe, expect, it } from "vitest";

import { buildApprovalEvent } from "../src/main/approval-event";

describe("审批事件", () => {
  it("从工具请求提取审批展示字段", () => {
    const event = buildApprovalEvent(
      {
        type: "tool.request",
        request_id: "req-1",
        run_id: "run-1",
        workspace_id: "ws-1",
        tool: "workspace.exec",
        path: ".",
        arguments: { command: "npm test", cwd: "desktop", timeout_ms: 5000 },
        requires_approval: false,
      },
      "seatbelt",
    );

    expect(event).toMatchObject({
      type: "tool.approval_required",
      request_id: "req-1",
      path: ".",
      operation: "workspace.exec",
      command: "npm test",
      cwd: "desktop",
      timeout_ms: 5000,
      sandbox: "seatbelt",
    });
  });

  it("优先使用顶层字段并归一化旧工具名", () => {
    const event = buildApprovalEvent(
      {
        type: "tool.request",
        request_id: "req-2",
        run_id: "run-1",
        workspace_id: "ws-1",
        tool: "fs.edit",
        path: "src/main.ts",
        patch: "-old\n+new",
        arguments: { content: "ignored" },
      },
      "unavailable",
    );

    expect(event.operation).toBe("workspace.edit");
    expect(event.patch).toBe("-old\n+new");
    expect(event.command).toBe("");
    expect(event.cwd).toBe(".");
    expect(event.timeout_ms).toBeNull();
  });
});
