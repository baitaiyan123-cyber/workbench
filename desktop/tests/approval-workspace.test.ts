import { describe, expect, it } from "vitest";

import { resolveApprovalWorkspace } from "../src/main/approval-workspace";

describe("审批请求的工作区解析", () => {
  it("按请求 workspace_id 查找，而不是依赖默认工作区", async () => {
    const workspace = {
      workspaceId: "workspace-2",
      displayName: "项目二",
      root: "/tmp/project-two",
      rootFingerprint: "sha256:second",
    };

    await expect(resolveApprovalWorkspace({
      getWorkspace: async (workspaceId: string) => workspaceId === workspace.workspaceId ? workspace : null,
    }, workspace.workspaceId)).resolves.toEqual(workspace);
  });

  it("找不到请求对应的工作区时返回明确错误", async () => {
    await expect(resolveApprovalWorkspace({
      getWorkspace: async () => null,
    }, "missing-workspace")).rejects.toThrow("工作区不存在");
  });
});
