import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { renderApp } from "../helpers/render-app";

const connectors = [{ id: "remote-1", name: "搜索", source: "remote" as const, transport: "streamable-http" as const, desiredEnabled: true, status: "running" as const, toolCount: 2, remote: { url: "http://127.0.0.1:3000/mcp" } }];

test("侧边栏在技能管理下方提供连接器管理入口", async () => {
  renderApp();
  const skillEntry = await screen.findByRole("button", { name: "技能管理" });
  const connectorEntry = await screen.findByRole("button", { name: "连接器管理" });
  expect(skillEntry.compareDocumentPosition(connectorEntry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("点击连接器管理打开独立页面并加载运行态", async () => {
  const user = userEvent.setup();
  const listConnectors = vi.fn(async () => connectors);
  const getMcpConfig = vi.fn(async () => ({
    path: "/tmp/mcp.json",
    source: '{"mcpServers":{"搜索":{"url":"http://127.0.0.1:3000/mcp"}}}',
    diagnostics: [],
    mtimeMs: 1,
    services: [{ name: "搜索", transport: "streamable-http" as const, status: "running" as const, toolCount: 2 }],
  }));
  renderApp({ listConnectors, getMcpConfig } as never);
  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  expect(await screen.findByRole("heading", { name: "连接器管理" })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "搜索" })).toHaveTextContent("运行中");
  expect(screen.queryByRole("dialog", { name: "管理连接器" })).not.toBeInTheDocument();
  expect(listConnectors).toHaveBeenCalled();
});

test("管理页返回聊天", async () => {
  const user = userEvent.setup();
  renderApp({ listConnectors: vi.fn(async () => connectors) });
  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(await screen.findByRole("button", { name: "返回聊天" }));
  expect(screen.getByText("准备好开始聊天")).toBeInTheDocument();
});
