import { describe, expect, it } from "vitest";

import { shouldRequireApproval } from "../src/main/approval-policy";

describe("权限审批策略", () => {
  it("默认权限下写改文件需要确认", () => {
    expect(shouldRequireApproval("workspace.write", false, "default")).toBe(true);
    expect(shouldRequireApproval("workspace.edit", false, "default")).toBe(true);
    expect(shouldRequireApproval("workspace.read", false, "default")).toBe(false);
  });

  it("完全访问下写改文件直接执行", () => {
    expect(shouldRequireApproval("workspace.write", false, "full")).toBe(false);
    expect(shouldRequireApproval("workspace.edit", false, "full")).toBe(false);
    expect(shouldRequireApproval("workspace.list", false, "full")).toBe(false);
  });

  it("非写工具的审批标记始终生效", () => {
    expect(shouldRequireApproval("workspace.read", true, "full")).toBe(true);
  });

  it("命令执行在默认模式逐条确认", () => {
    expect(shouldRequireApproval("workspace.exec", false, "default")).toBe(true);
  });

  it("命令执行在完全访问模式自动运行", () => {
    expect(shouldRequireApproval("workspace.exec", false, "full")).toBe(false);
  });

  it("完全访问下服务端标记的写改审批也直接放行", () => {
    expect(shouldRequireApproval("workspace.write", true, "full")).toBe(false);
    expect(shouldRequireApproval("workspace.edit", true, "full")).toBe(false);
  });
});
