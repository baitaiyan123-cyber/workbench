import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ConnectorView, ModelView } from "../../src/renderer/types";
import { renderApp } from "../helpers/render-app";

const model: ModelView = { id: "model-1", name: "GPT", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o", contextWindowTokens: 300_000 };
const connectors: ConnectorView[] = [
  { id: "closed-1", name: "关闭", source: "package", transport: "stdio", desiredEnabled: false, status: "closed", toolCount: 0 },
  { id: "remote-1", name: "搜索", source: "remote", transport: "streamable-http", desiredEnabled: true, status: "running", toolCount: 2, remote: { url: "https://example.com/mcp" } },
];
const conversationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function ready(overrides: Record<string, unknown> = {}) {
  return { getAuthState: vi.fn(async () => ({ authenticated: true })), listModels: vi.fn(async () => ({ activeModelId: model.id, models: [model] })), listConnectors: vi.fn(async () => connectors), ...overrides };
}

describe("连接器选择与管理", () => {
  it("picker 只展示 running connector", async () => {
    renderApp(ready());
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "选择连接器" }));
    expect(screen.queryByText("关闭")).not.toBeInTheDocument();
    expect(screen.getByText("搜索")).toBeInTheDocument();
  });

  it("多选保存 connector IDs", async () => {
    const { api } = renderApp(ready({ listConversations: vi.fn(async () => [{ id: "11111111-1111-4111-8111-111111111111", title: "当前会话", updated_at: "2026-11-22T00:00:00Z", workspace_id: null }]) }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "当前会话" }));
    await user.click(await screen.findByRole("button", { name: "选择连接器" }));
    await user.click(screen.getByRole("switch", { name: "搜索 会话使用开关" }));
    await waitFor(() => expect(api.setConnectorSelection).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", ["remote-1"]));
  });

  it("发送消息携带 connectorIds", async () => {
    const { api } = renderApp(ready());
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /选择连接器/ }));
    await user.click(screen.getByRole("switch", { name: "搜索 会话使用开关" }));
    const textarea = screen.getByPlaceholderText("今天想做些什么？");
    await user.type(textarea, "帮我查一下");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(api.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ connectorIds: ["remote-1"] })));
  });

  it("打开历史会话只恢复仍存在且 running 的 ID", async () => {
    const { api } = renderApp(ready({
      listConversations: vi.fn(async () => [{ id: conversationId, title: "历史会话", updated_at: "2026-11-22T00:00:00Z", workspace_id: null }]),
      getConnectorSelection: vi.fn(async () => ["closed-1", "remote-1"]),
    }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "历史会话" }));
    await user.click(await screen.findByRole("button", { name: /^(选择连接器|已选择 \d+ 个连接器)$/ }));
    expect(screen.getByRole("switch", { name: "搜索 会话使用开关" })).toHaveAttribute("aria-checked", "true");
    expect(api.setConnectorSelection).not.toHaveBeenCalledWith(conversationId, ["closed-1", "remote-1"]);
  });

  it("连接器菜单管理入口进入独立页面", async () => {
    renderApp(ready());
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "选择连接器" }));
    await user.click(screen.getByRole("button", { name: "管理连接器" }));
    expect(await screen.findByRole("heading", { name: "连接器管理" })).toBeInTheDocument();
  });
});
