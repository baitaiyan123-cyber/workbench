import { describe, expect, it } from "vitest";

import { getConnectionPrerequisite } from "../src/main/connection-state";

describe("自动连接前置条件", () => {
  it("同时缺少登录令牌和工作区时优先提示登录", () => {
    expect(getConnectionPrerequisite(false, false)).toBe("AUTH_REQUIRED");
  });

  it("已有登录令牌但缺少工作区时不阻塞普通聊天", () => {
    expect(getConnectionPrerequisite(true, false)).toBeNull();
  });
});
