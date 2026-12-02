import type { ProgressItem } from "./state";

type Phase = "start" | "done" | "fail";

function phaseOf(status: string): Phase {
  if (status === "succeeded") return "done";
  if (status === "failed") return "fail";
  return "start";
}

function formatSeconds(durationMs: number): string {
  const seconds = Math.round((durationMs / 1000) * 10) / 10;
  return `${seconds} 秒`;
}

function mcpCopy(item: ProgressItem, phase: Phase): { title: string; summary: string } {
  const base = item.connectorName && item.tool
    ? `${item.connectorName} · ${item.tool}`
    : item.connectorName || item.tool || "";
  if (phase === "done") {
    const parts = [
      base,
      typeof item.durationMs === "number" ? formatSeconds(item.durationMs) : "",
      typeof item.resultChars === "number" ? `${item.resultChars} 字符` : "",
    ].filter(Boolean);
    return {
      title: item.tool ? `MCP 调用完成：${item.tool}` : "MCP 调用完成",
      summary: parts.join(" · "),
    };
  }
  if (phase === "fail") {
    return {
      title: item.tool ? `MCP 调用失败：${item.tool}` : "MCP 调用失败",
      summary: [base, item.summary].filter(Boolean).join(" · "),
    };
  }
  return {
    title: item.tool ? `正在调用 MCP 工具：${item.tool}` : "正在调用 MCP 工具",
    summary: base || "准备调用 MCP 工具",
  };
}

export function progressCopy(item: ProgressItem): { title: string; summary: string } {
  if (!item.source) return { title: item.title, summary: item.summary };
  if (item.status === "blocked") {
    return { title: "已停止重复调用", summary: item.summary || "系统已停止重复调用" };
  }
  const phase = phaseOf(item.status);
  switch (item.source) {
    case "mcp":
      return mcpCopy(item, phase);
    case "builtin-web-search":
      return {
        title: phase === "done" ? "联网搜索完成" : phase === "fail" ? "联网搜索失败" : "正在调用联网搜索",
        summary: item.summary,
      };
    case "mcp-result-reader":
      return {
        title: phase === "done" ? "MCP 结果读取完成" : phase === "fail" ? "MCP 结果读取失败" : "正在读取 MCP 结果",
        summary: item.summary,
      };
    case "workspace":
      if (item.stage === "command") {
        return {
          title: phase === "done" ? "命令执行完成" : phase === "fail" ? "命令执行失败" : "正在执行命令",
          summary: item.summary,
        };
      }
      return {
        title: phase === "done"
          ? (item.tool ? `工具调用完成：${item.tool}` : "工具调用完成")
          : phase === "fail"
            ? (item.tool ? `工具调用失败：${item.tool}` : "工具调用失败")
            : (item.tool ? `正在调用工具：${item.tool}` : "正在调用工具"),
        summary: item.summary,
      };
    default:
      return { title: item.title, summary: item.summary };
  }
}
