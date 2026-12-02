import { describe, expect, it } from "vitest";

import { progressCopy } from "../src/renderer/progress-copy";

const base = { stage: "mcp", status: "running", title: "", summary: "" };

describe("progressCopy", () => {
  it("MCP 使用工具名和连接器摘要", () => {
    expect(progressCopy({ ...base, source: "mcp", tool: "analyze_design", connectorName: "lanhu-mcp" }))
      .toEqual({ title: "正在调用 MCP 工具：analyze_design", summary: "lanhu-mcp · analyze_design" });
  });

  it("MCP 工具名缺失时使用无名称文案", () => {
    expect(progressCopy({ ...base, source: "mcp", connectorName: "lanhu-mcp" }).title)
      .toBe("正在调用 MCP 工具");
  });

  it("blocked 统一显示已停止重复调用", () => {
    expect(progressCopy({ ...base, source: "mcp", status: "blocked", summary: "返回数据过大" }))
      .toEqual({ title: "已停止重复调用", summary: "返回数据过大" });
  });

  it("内置联网和工作区文案按来源区分", () => {
    expect(progressCopy({ ...base, stage: "web_search", source: "builtin-web-search" }).title)
      .toBe("正在调用联网搜索");
    expect(progressCopy({ ...base, stage: "tool", source: "workspace", tool: "workspace.read" }).title)
      .toBe("正在调用工具：workspace.read");
    expect(progressCopy({ ...base, stage: "command", source: "workspace" }).title)
      .toBe("正在执行命令");
  });

  it("没有 source 的历史数据回退到存储文案", () => {
    expect(progressCopy({ stage: "web_search", status: "succeeded", title: "联网检索完成", summary: "旧摘要" }))
      .toEqual({ title: "联网检索完成", summary: "旧摘要" });
  });

  it("MCP 完成时拼接耗时与结果字符数", () => {
    expect(progressCopy({
      ...base,
      source: "mcp",
      status: "succeeded",
      tool: "analyze_design",
      connectorName: "lanhu-mcp",
      durationMs: 1500,
      resultChars: 2048,
    })).toEqual({
      title: "MCP 调用完成：analyze_design",
      summary: "lanhu-mcp · analyze_design · 1.5 秒 · 2048 字符",
    });
  });

  it("MCP 失败时拼接基础摘要与错误摘要", () => {
    expect(progressCopy({
      ...base,
      source: "mcp",
      status: "failed",
      tool: "analyze_design",
      connectorName: "lanhu-mcp",
      summary: "返回数据过大",
    })).toEqual({
      title: "MCP 调用失败：analyze_design",
      summary: "lanhu-mcp · analyze_design · 返回数据过大",
    });
  });

  it("MCP 结果读取器按来源给文案", () => {
    expect(progressCopy({ ...base, source: "mcp-result-reader", status: "running" }).title)
      .toBe("正在读取 MCP 结果");
    expect(progressCopy({ ...base, source: "mcp-result-reader", status: "succeeded" }).title)
      .toBe("MCP 结果读取完成");
    expect(progressCopy({ ...base, source: "mcp-result-reader", status: "failed" }).title)
      .toBe("MCP 结果读取失败");
  });
});
