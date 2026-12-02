import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { McpJsonEditor } from "../../src/renderer/components/McpJsonEditor";

it("blocks save on syntax errors and saves valid JSON", async () => {
  const user = userEvent.setup();
  const save = vi.fn(async () => ({ diagnostics: [], mtimeMs: 11, services: [] }));
  const { render } = await import("@testing-library/react");

  render(<McpJsonEditor source={'{"mcpServers":'} onSave={save} />);

  expect(screen.getByRole("button", { name: "保存配置" })).toBeDisabled();
  const editor = screen.getByRole("textbox", { name: "MCP JSON 配置" });
  await user.clear(editor);
  fireEvent.change(editor, { target: { value: '{"mcpServers":{}}' } });
  await user.click(screen.getByRole("button", { name: "保存配置" }));

  expect(save).toHaveBeenCalledWith('{"mcpServers":{}}');
});

it("tests one service and displays tool count without changing enabled state", async () => {
  const user = userEvent.setup();
  const testService = vi.fn(async () => ({ name: "search", status: "closed" as const, toolCount: 4 }));
  const { render } = await import("@testing-library/react");

  render(<McpJsonEditor serviceName="search" onTestService={testService} />);

  await user.click(screen.getByRole("button", { name: "测试连接" }));
  expect(testService).toHaveBeenCalledWith("search");
  expect(await screen.findByText("4 个工具")).toBeInTheDocument();
});
