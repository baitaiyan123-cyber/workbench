// @vitest-environment node
import { describe, expect, it } from "vitest";

import config from "../vite.config";

describe("Electron 文件页面构建配置", () => {
  it("使用相对资源路径以支持 loadFile", () => {
    expect(config.base).toBe("./");
  });
});
