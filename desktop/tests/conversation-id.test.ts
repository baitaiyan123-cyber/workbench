import { describe, expect, it } from "vitest";

import { isUuid } from "../src/main/conversation-id";

describe("会话 ID 校验", () => {
  it("接受标准 UUID", () => {
    expect(isUuid("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
  });

  it("拒绝 null、普通字符串和空值", () => {
    expect(isUuid(null)).toBe(false);
    expect(isUuid("null")).toBe(false);
    expect(isUuid("new-conversation")).toBe(false);
    expect(isUuid("")).toBe(false);
  });
});
