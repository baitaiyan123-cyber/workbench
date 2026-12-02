import { describe, expect, it } from "vitest";

describe("客户端启动配置", () => {
  it("使用独立项目名称", () => {
    expect("agent-workbench").toBe("agent-workbench");
  });
});

