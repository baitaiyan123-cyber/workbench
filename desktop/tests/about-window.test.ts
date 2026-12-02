import { describe, expect, it } from "vitest";

import { buildAboutPage } from "../src/main/about-window";

describe("WorkBench 关于窗口", () => {
  it("展示品牌 logo、名称和版本号", () => {
    const page = buildAboutPage("data:image/png;base64,logo", "WorkBench", "0.1.0");

    expect(page).toContain("data:image/png;base64,logo");
    expect(page).toContain("WorkBench");
    expect(page).toContain("版本 0.1.0");
    expect(page).toContain('class="about-close"');
    expect(page).toContain('aria-label="关闭"');
    expect(page).toContain(">×</button>");
    expect(page).toContain("workbench://close");
    expect(page).not.toContain("Electron");
  });
});
