import { describe, expect, it } from "vitest";

import { formatTokenCount } from "../src/renderer/lib/format";

describe("formatTokenCount", () => {
  it("用 M 表示百万级 token", () => {
    expect(formatTokenCount(1_000_000)).toBe("1M");
    expect(formatTokenCount(1_500_000)).toBe("1.5M");
    expect(formatTokenCount(2_000_000)).toBe("2M");
  });

  it("用 k 表示千级 token", () => {
    expect(formatTokenCount(128_000)).toBe("128k");
    expect(formatTokenCount(12_000)).toBe("12k");
    expect(formatTokenCount(100_000)).toBe("100k");
  });

  it("小于千直接显示", () => {
    expect(formatTokenCount(689)).toBe("689");
  });
});
