import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";

const connectors = [
  {
    id: "local-1",
    name: "DeepSeek",
    source: "package" as const,
    transport: "stdio" as const,
    desiredEnabled: false,
    status: "closed" as const,
    toolCount: 0,
    package: { packagePath: "/tmp/deepseek", runtime: "node" as const, command: "node", args: ["dist/index.js"], cwd: ".", env: {}, installState: "ready" },
  },
  {
    id: "remote-1",
    name: "搜索",
    source: "remote" as const,
    transport: "streamable-http" as const,
    desiredEnabled: true,
    status: "running" as const,
    toolCount: 2,
    remote: { url: "https://example.com/mcp" },
  },
];

it("侧边栏进入连接器独立管理页", async () => {
  const user = userEvent.setup();
  renderApp({ listConnectors: vi.fn(async () => connectors) });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));

  expect(await screen.findByRole("heading", { name: "连接器管理" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "管理连接器" })).not.toBeInTheDocument();
});

it("加载 mcp.json 并展示已配置的远程服务", async () => {
  const user = userEvent.setup();
  const getMcpConfig = vi.fn(async () => ({
    path: "/tmp/mcp.json",
    source: '{"mcpServers":{"search":{"url":"https://example.com/mcp"}}}',
    diagnostics: [],
    mtimeMs: 10,
    services: [{ name: "search", transport: "streamable-http" as const, status: "closed" as const, toolCount: 0 }],
  }));
  renderApp({ listConnectors: vi.fn(async () => []), getMcpConfig } as never);

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));

  expect(await screen.findByRole("button", { name: "search" })).toBeInTheDocument();
  expect(screen.queryByText("/tmp/mcp.json")).not.toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: "添加 MCP" })[0]);
  expect(await screen.findByText("/tmp/mcp.json")).toBeInTheDocument();
  expect(getMcpConfig).toHaveBeenCalledTimes(1);
});

it("管理页展示配置与运行态并允许开启本地连接器", async () => {
  const user = userEvent.setup();
  const enableConnector = vi.fn(async () => connectors);
  renderApp({ listConnectors: vi.fn(async () => connectors), enableConnector });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  const card = await screen.findByRole("article", { name: "DeepSeek" });
  expect(within(card).getByText("已关闭")).toBeInTheDocument();
  await user.click(within(card).getByRole("button", { name: "开启 DeepSeek" }));
  expect(enableConnector).toHaveBeenCalledWith("local-1");
});

it("开启连接器时显示 loading 状态并禁用按钮", async () => {
  const user = userEvent.setup();
  const enableConnector = vi.fn(() => new Promise<typeof connectors>(() => undefined));
  renderApp({ listConnectors: vi.fn(async () => connectors), enableConnector });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  const card = await screen.findByRole("article", { name: "DeepSeek" });
  const enableButton = within(card).getByRole("button", { name: "开启 DeepSeek" });
  await user.click(enableButton);

  expect(within(enableButton).getByText("安装依赖中")).toBeInTheDocument();
  expect(enableButton).toBeDisabled();
  expect(enableButton).toHaveAttribute("aria-busy", "true");
});

it("导入弹框先展示说明，不自动打开文件选择器", async () => {
  const user = userEvent.setup();
  const importConnectorPackage = vi.fn(async () => ({ analysisId: null, analysis: null }));
  renderApp({ listConnectors: vi.fn(async () => []), importConnectorPackage });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(await screen.findByRole("button", { name: "导入 MCP 代码包" }));

  expect(await screen.findByRole("dialog", { name: "导入 MCP 代码包" })).toHaveTextContent("仅支持 ZIP 文件");
  expect(screen.getByRole("button", { name: "选择 ZIP 文件" })).toBeInTheDocument();
  expect(importConnectorPackage).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "选择 ZIP 文件" }));
  await waitFor(() => expect(importConnectorPackage).toHaveBeenCalledTimes(1));
});

it("导入失败时在弹框内显示错误并允许重新选择", async () => {
  const user = userEvent.setup();
  const importConnectorPackage = vi.fn(async () => { throw new Error("连接器包体积过大（最多 200MB）"); });
  renderApp({ listConnectors: vi.fn(async () => []), importConnectorPackage });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(await screen.findByRole("button", { name: "导入 MCP 代码包" }));
  await user.click(screen.getByRole("button", { name: "选择 ZIP 文件" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("最多 200MB");
  expect(screen.getByRole("button", { name: "重新选择 ZIP 文件" })).toBeInTheDocument();
});

it("导入弹框只能通过关闭按钮关闭", async () => {
  const user = userEvent.setup();
  renderApp({ listConnectors: vi.fn(async () => []) });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(await screen.findByRole("button", { name: "导入 MCP 代码包" }));
  const dialog = await screen.findByRole("dialog", { name: "导入 MCP 代码包" });
  await user.click(dialog.parentElement as HTMLElement);
  expect(screen.getByRole("dialog", { name: "导入 MCP 代码包" })).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("dialog", { name: "导入 MCP 代码包" })).not.toBeInTheDocument();
});

it("允许手动新增环境变量并随导入提交", async () => {
  const user = userEvent.setup();
  const confirmConnectorImport = vi.fn(async () => undefined);
  const importConnectorPackage = vi.fn(async () => ({
    analysisId: "analysis-1",
    analysis: {
      runtime: "node" as const,
      candidates: [{ transport: "stdio" as const, command: "node", args: ["index.js"], cwd: ".", confidence: "high" as const, reason: "test" }],
      env: [],
      install: null,
      build: null,
    },
  }));
  renderApp({ listConnectors: vi.fn(async () => []), importConnectorPackage, confirmConnectorImport });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(await screen.findByRole("button", { name: "导入 MCP 代码包" }));
  await user.click(screen.getByRole("button", { name: "选择 ZIP 文件" }));
  await screen.findByRole("button", { name: "新增环境变量" });
  await user.click(screen.getByRole("button", { name: "新增环境变量" }));
  await user.type(screen.getByLabelText("环境变量名称 1"), "DEEPSEEK_USER_TOKEN");
  await user.type(screen.getByLabelText("环境变量值 1"), "web-token");
  await user.click(screen.getByRole("button", { name: "标记为敏感 1" }));
  await user.click(screen.getByRole("button", { name: "保存并关闭" }));

  expect(confirmConnectorImport).toHaveBeenCalledWith(expect.objectContaining({
    env: { DEEPSEEK_USER_TOKEN: "web-token" },
    envMeta: [expect.objectContaining({ name: "DEEPSEEK_USER_TOKEN", secret: true })],
  }));
});

it("使用高级配置覆盖自动推断的启动候选", async () => {
  const user = userEvent.setup();
  const confirmConnectorImport = vi.fn(async () => undefined);
  const importConnectorPackage = vi.fn(async () => ({
    analysisId: "analysis-advanced",
    analysis: {
      runtime: "node" as const,
      candidates: [{ transport: "stdio" as const, command: "npm", args: ["run", "start"], cwd: ".", confidence: "high" as const, reason: "package.json" }],
      env: [],
      install: null,
      build: null,
    },
  }));
  renderApp({ listConnectors: vi.fn(async () => []), importConnectorPackage, confirmConnectorImport });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(await screen.findByRole("button", { name: "导入 MCP 代码包" }));
  await user.click(screen.getByRole("button", { name: "选择 ZIP 文件" }));
  await user.click(screen.getByRole("button", { name: "高级启动配置" }));
  await user.clear(screen.getByLabelText("启动命令"));
  await user.type(screen.getByLabelText("启动命令"), "python");
  fireEvent.change(screen.getByLabelText("启动参数"), { target: { value: "server.py\n--stdio" } });
  await user.click(screen.getByRole("button", { name: "保存并关闭" }));

  expect(confirmConnectorImport).toHaveBeenCalledWith(expect.objectContaining({
    candidate: expect.objectContaining({ command: "python", args: ["server.py", "--stdio"], cwd: "." }),
  }));
});

it("远程 MCP 统一通过 mcp.json 配置，编辑器只在弹框中展示", async () => {
  const user = userEvent.setup();
  renderApp({ listConnectors: vi.fn(async () => []) });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  expect(screen.queryByRole("button", { name: "配置远程 MCP" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "添加 MCP" })).toHaveLength(1);
  expect(screen.getByText("暂无数据")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "MCP JSON 配置" })).not.toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: "添加 MCP" })[0]);
  expect(await screen.findByRole("dialog", { name: "添加 MCP 服务" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "MCP JSON 配置" })).toBeInTheDocument();
});

it("添加 MCP 和导入配置都先打开 JSON 弹框，取消不会保存", async () => {
  const user = userEvent.setup();
  const saveMcpConfig = vi.fn(async () => ({ diagnostics: [], services: [], mtimeMs: 2 }));
  const importMcpConfig = vi.fn(async () => ({
    path: "/tmp/import.json",
    source: '{"mcpServers":{"imported":{"url":"https://example.com/mcp"}}}',
    diagnostics: [],
    services: [],
    mtimeMs: 1,
  }));
  renderApp({ listConnectors: vi.fn(async () => []), saveMcpConfig, importMcpConfig } as never);

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(screen.getAllByRole("button", { name: "添加 MCP" })[0]);
  expect(await screen.findByRole("dialog", { name: "添加 MCP 服务" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("dialog", { name: "添加 MCP 服务" })).not.toBeInTheDocument();
  expect(saveMcpConfig).not.toHaveBeenCalled();

  await user.click(screen.getAllByRole("button", { name: "导入配置" })[0]);
  const dialog = await screen.findByRole("dialog", { name: "导入 MCP 配置" });
  expect(importMcpConfig).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "导入配置" }));
  await waitFor(() => expect(importMcpConfig).toHaveBeenCalledTimes(1));
  expect(within(dialog).getByRole("textbox", { name: "MCP JSON 配置" })).toHaveValue('{"mcpServers":{"imported":{"url":"https://example.com/mcp"}}}');
  expect(saveMcpConfig).not.toHaveBeenCalled();
});

it("MCP JSON 弹框只能通过关闭按钮关闭", async () => {
  const user = userEvent.setup();
  renderApp({ listConnectors: vi.fn(async () => []) });

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(screen.getByRole("button", { name: "添加 MCP" }));
  const dialog = await screen.findByRole("dialog", { name: "添加 MCP 服务" });
  await user.click(dialog.parentElement as HTMLElement);
  expect(screen.getByRole("dialog", { name: "添加 MCP 服务" })).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("dialog", { name: "添加 MCP 服务" })).not.toBeInTheDocument();
});

it("保存添加的 MCP 后立即展示服务卡片", async () => {
  const user = userEvent.setup();
  const saveMcpConfig = vi.fn(async () => ({
    diagnostics: [],
    services: [{ name: "new-mcp", source: "remote" as const, transport: "streamable-http" as const, status: "closed" as const, toolCount: 0 }],
    mtimeMs: 2,
  }));
  renderApp({ listConnectors: vi.fn(async () => []), saveMcpConfig } as never);

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(screen.getByRole("button", { name: "添加 MCP" }));
  const dialog = await screen.findByRole("dialog", { name: "添加 MCP 服务" });
  await user.click(within(dialog).getByRole("button", { name: "保存配置" }));

  expect(await screen.findByRole("button", { name: "new-mcp" })).toHaveTextContent("mcp.json");
  expect(saveMcpConfig).toHaveBeenCalledTimes(1);
});

it("MCP 配置有错误时不关闭弹框", async () => {
  const user = userEvent.setup();
  const saveMcpConfig = vi.fn(async () => ({
    diagnostics: [{ path: "mcpServers.new-mcp.url", message: "url must be a valid URL", severity: "error" as const }],
    services: [],
    mtimeMs: null,
  }));
  renderApp({ listConnectors: vi.fn(async () => []), saveMcpConfig } as never);

  await user.click(await screen.findByRole("button", { name: "连接器管理" }));
  await user.click(screen.getByRole("button", { name: "添加 MCP" }));
  const dialog = await screen.findByRole("dialog", { name: "添加 MCP 服务" });
  await user.click(within(dialog).getByRole("button", { name: "保存配置" }));

  expect(screen.getByRole("dialog", { name: "添加 MCP 服务" })).toBeInTheDocument();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("url must be a valid URL");
});
